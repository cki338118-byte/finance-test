import Decimal from 'decimal.js';
import { releaseBorrowerUsage, releaseProvision } from './assets';
import { interestForDays } from './interest';
import { addDeal, addFlow, findDeal, postEntry, touchDeal, touchFlow } from './ledger';
import { ZERO, round2 } from './money';
import type {
  AccountCode, BankState, CashFlow, Day, Deal, DealKind, GameConfig, GameContext, InterestMode,
} from './types';

/** Счёт основной суммы для каждого вида сделки. */
export const PRINCIPAL_ACCOUNT: Record<DealKind, AccountCode> = {
  deposit_retail: 'DEPOSITS_RETAIL', deposit_corp: 'DEPOSITS_CORP', current_account: 'CURRENT_ACCOUNTS',
  interbank_borrow: 'INTERBANK_LIAB', bond_issue: 'BONDS_ISSUED', repo: 'REPO', emergency: 'EMERGENCY',
  loan: 'LOANS', interbank_lend: 'INTERBANK_ASSET', bond_holding: 'BONDS',
};

/** Счёт расходов (обязательства) или доходов (активы) по процентам. */
const INTEREST_ACCOUNT: Partial<Record<DealKind, AccountCode>> = {
  deposit_retail: 'EXP_DEPOSIT_INTEREST', deposit_corp: 'EXP_DEPOSIT_INTEREST', current_account: 'EXP_DEPOSIT_INTEREST',
  interbank_borrow: 'EXP_INTERBANK_INTEREST', bond_issue: 'EXP_BOND_INTEREST', repo: 'EXP_REPO', emergency: 'EXP_EMERGENCY',
  loan: 'INC_LOAN_INTEREST', interbank_lend: 'INC_INTERBANK',
};

/** Русские названия для календаря и сообщений. */
export const KIND_RU: Record<DealKind, { name: string; principalMemo: string; interestMemo: string; cause: string }> = {
  deposit_retail: { name: 'депозит населения', principalMemo: 'Возврат депозита населения', interestMemo: 'Проценты по депозиту населения', cause: 'возврата депозита' },
  deposit_corp: { name: 'депозит предприятий', principalMemo: 'Возврат депозита предприятий', interestMemo: 'Проценты по депозиту предприятий', cause: 'возврата депозита' },
  current_account: { name: 'текущие счета', principalMemo: 'Возврат средств с текущих счетов', interestMemo: 'Проценты по текущим счетам', cause: 'выплаты процентов по текущим счетам' },
  interbank_borrow: { name: 'межбанковский кредит', principalMemo: 'Возврат межбанковского кредита', interestMemo: 'Проценты по межбанковскому кредиту', cause: 'возврата межбанковского кредита' },
  bond_issue: { name: 'облигации банка', principalMemo: 'Погашение выпущенных облигаций', interestMemo: 'Проценты по облигациям банка', cause: 'погашения облигаций' },
  repo: { name: 'РЕПО', principalMemo: 'Возврат денег по РЕПО', interestMemo: 'Проценты по РЕПО', cause: 'закрытия РЕПО' },
  emergency: { name: 'аварийный кредит регулятора', principalMemo: 'Возврат аварийного кредита регулятора', interestMemo: 'Проценты по аварийному кредиту', cause: 'возврата аварийного кредита' },
  loan: { name: 'кредит', principalMemo: 'Возврат кредита заёмщиком', interestMemo: 'Проценты по кредиту', cause: 'возврата кредита' },
  interbank_lend: { name: 'межбанковский заём', principalMemo: 'Возврат межбанковского займа', interestMemo: 'Проценты по межбанковскому займу', cause: 'возврата займа' },
  bond_holding: { name: 'облигации', principalMemo: 'Погашение облигаций', interestMemo: 'Доход по облигациям', cause: 'погашения облигаций' },
};

export const liabilityAccount = (kind: DealKind): AccountCode => PRINCIPAL_ACCOUNT[kind];
export const interestExpenseAccount = (kind: DealKind): AccountCode => {
  const a = INTEREST_ACCOUNT[kind];
  if (!a) throw new Error(`Нет счёта процентов для ${kind}`);
  return a;
};

/** День месяца (1…daysInMonth) совпадает с днём процентов. */
export function isInterestDay(day: Day, cfg: GameConfig): boolean {
  return ((day - 1) % cfg.daysInMonth) + 1 === cfg.interestDay;
}

/** Ближайший день процентов не раньше заданного дня. */
export function nextInterestDay(onOrAfter: Day, cfg: GameConfig): Day {
  let d = onOrAfter;
  while (!isInterestDay(d, cfg)) d++;
  return d;
}

/** Дни выплаты процентов и день, по который проценты накоплены к выплате. */
function paySequence(deal: Deal, cfg: GameConfig, horizonDay: Day): { payDay: Day; coverEnd: Day }[] {
  if (deal.interestMode === 'at_maturity') {
    return deal.maturityDay === null ? [] : [{ payDay: deal.maturityDay, coverEnd: deal.maturityDay }];
  }
  const out: { payDay: Day; coverEnd: Day }[] = [];
  const last = deal.maturityDay;
  let from = deal.startDay;
  for (;;) {
    const pay = nextInterestDay(from, cfg);
    if (last !== null) {
      out.push({ payDay: pay, coverEnd: Math.min(pay, last) });
      if (pay >= last) break;
    } else {
      if (pay > horizonDay) break;
      out.push({ payDay: pay, coverEnd: pay });
    }
    from = pay + 1;
  }
  return out;
}

/** Начисленные, но не полученные/не выплаченные проценты (за вычетом списанных при дефолте). */
export function unpaidInterest(deal: Deal): Decimal {
  const written = (deal.meta.interestWrittenOff as Decimal | undefined) ?? ZERO;
  return deal.accrued.minus(deal.paid).minus(written);
}

/** Отменяет все ещё не проведённые платежи сделки. */
export function cancelDealFlows(bank: BankState, deal: Deal): void {
  for (const f of bank.flows) {
    if (f.dealId === deal.id && f.status === 'scheduled') {
      f.status = 'cancelled';
      touchFlow(bank, f);
    }
  }
}

/**
 * Накопленные проценты за дни startDay…coverEnd (включительно).
 * Если сделка продлена, за дни продления действует ставка продления (meta.extension).
 */
function cumInterest(deal: Deal, coverEnd: Day): Decimal {
  const ext = deal.meta.extension as { fromDay: Day; rate: Decimal } | undefined;
  if (!ext || coverEnd < ext.fromDay) return interestForDays(deal.principal, deal.rate, coverEnd - deal.startDay + 1);
  return interestForDays(deal.principal, deal.rate, ext.fromDay - deal.startDay)
    .plus(interestForDays(deal.principal, ext.rate, coverEnd - ext.fromDay + 1));
}

function paymentAmounts(deal: Deal, cfg: GameConfig, horizonDay: Day): { payDay: Day; amount: Decimal }[] {
  let prev = ZERO;
  return paySequence(deal, cfg, horizonDay).map((s) => {
    const cum = cumInterest(deal, s.coverEnd);
    const amount = cum.minus(prev);
    prev = cum;
    return { payDay: s.payDay, amount };
  });
}

/** Потоки процентов по накопленному итогу: сумма платежей = полные проценты без дрейфа копеек. */
export function buildInterestFlows(deal: Deal, ctx: GameContext, horizonDay: Day): CashFlow[] {
  const direction = deal.side === 'liability' ? 'out' : 'in';
  return paymentAmounts(deal, ctx.config, horizonDay)
    .filter((p) => p.amount.gt(0))
    .map((p) => ({
      id: ctx.newId(), bankId: deal.bankId, dealId: deal.id, dueDay: p.payDay, kind: 'interest' as const, direction,
      amount: p.amount, status: 'scheduled' as const, memo: KIND_RU[deal.kind].interestMemo, paidDay: null,
    }));
}

/** Сумма процентов, которая будет выплачена в указанный день по текущим условиям сделки (для календаря). */
export function projectedInterestFlow(deal: Deal, dueDay: Day, ctx: GameContext): Decimal {
  const horizon = ctx.totalDays + ctx.config.daysInMonth;
  return paymentAmounts(deal, ctx.config, horizon).find((p) => p.payDay === dueDay)?.amount ?? ZERO;
}

export function openLiability(
  bank: BankState,
  ctx: GameContext,
  p: {
    kind: 'deposit_retail' | 'deposit_corp' | 'current_account' | 'interbank_borrow' | 'bond_issue' | 'repo' | 'emergency';
    amount: Decimal; rate: Decimal; startDay?: Day; termDays: number | null; counterpartyId?: string;
    fxUsd?: Decimal | null; interestMode?: InterestMode; meta?: Record<string, unknown>;
  },
): Deal {
  const startDay = p.startDay ?? ctx.day;
  const maturityDay = p.termDays === null ? null : startDay + p.termDays - 1;
  const defaultMode: InterestMode =
    p.kind === 'repo' || p.kind === 'interbank_borrow' || p.kind === 'emergency' ? 'at_maturity' : 'interest_day';
  const deal: Deal = {
    id: ctx.newId(), bankId: bank.id, kind: p.kind, side: 'liability',
    counterpartyId: p.counterpartyId ?? (p.kind === 'emergency' ? 'regulator' : 'market'),
    principal: p.amount, fxUsd: p.fxUsd ?? null, rate: p.rate, startDay, maturityDay,
    interestMode: p.interestMode ?? defaultMode, accrued: ZERO, paid: ZERO, accrualThrough: startDay - 1,
    status: 'active', carrying: p.amount, meta: { ...(p.meta ?? {}) },
  };
  postEntry(bank, {
    day: ctx.day, kind: `open_${p.kind}`, memo: `Привлечено: ${KIND_RU[p.kind].name}`, dealId: deal.id,
    lines: [{ account: 'CASH', amount: p.amount }, { account: PRINCIPAL_ACCOUNT[p.kind], amount: p.amount.neg() }],
  }, ctx);
  addDeal(bank, deal);
  if (maturityDay !== null) {
    addFlow(bank, {
      id: ctx.newId(), bankId: bank.id, dealId: deal.id, dueDay: maturityDay, kind: 'principal', direction: 'out',
      amount: p.amount, status: 'scheduled', memo: KIND_RU[p.kind].principalMemo, paidDay: null,
    });
  }
  for (const f of buildInterestFlows(deal, ctx, ctx.totalDays + ctx.config.daysInMonth)) addFlow(bank, f);
  return deal;
}

/** Начисляет проценты за день `day` накопленным итогом. Повторный вызов за тот же день ничего не делает. */
export function accrueDeal(bank: BankState, ctx: GameContext, deal: Deal, day: Day): Decimal {
  if (deal.kind === 'bond_holding') return ZERO; // облигации переоцениваются целиком (assets.markBonds)
  if (deal.status !== 'active' || day < deal.startDay || day <= deal.accrualThrough) return ZERO;
  deal.accrualThrough = day;
  const last = deal.maturityDay === null ? day : Math.min(day, deal.maturityDay);
  const delta = cumInterest(deal, last).minus(deal.accrued);
  touchDeal(bank, deal);
  if (delta.lte(0)) return ZERO;
  const lines = deal.side === 'liability'
    ? [{ account: interestExpenseAccount(deal.kind), amount: delta }, { account: 'ACCRUED_PAYABLE' as const, amount: delta.neg() }]
    : [{ account: 'ACCRUED_RECEIVABLE' as const, amount: delta }, { account: interestExpenseAccount(deal.kind), amount: delta.neg() }];
  postEntry(bank, {
    day, kind: 'accrual', memo: `Начислены проценты: ${KIND_RU[deal.kind].name}`, dealId: deal.id, lines,
  }, ctx);
  deal.accrued = deal.accrued.plus(delta);
  return delta;
}

function releaseCollateral(bank: BankState, deal: Deal): void {
  const col = deal.meta.collateral as { lotId: string; face: Decimal }[] | undefined;
  if (!col) return;
  for (const c of col) {
    const lot = findDeal(bank, c.lotId);
    if (!lot) continue;
    const cur = (lot.meta.encumbered as Decimal | undefined) ?? ZERO;
    lot.meta.encumbered = cur.minus(c.face);
    touchDeal(bank, lot);
  }
}

/** Проводит плановый платёж. Уже проведённый или отменённый поток повторно не проводится. */
export function settleFlow(bank: BankState, ctx: GameContext, flow: CashFlow): void {
  if (flow.status !== 'scheduled') return;
  const deal = flow.dealId ? findDeal(bank, flow.dealId) : undefined;
  if (!deal) throw new Error(`Поток ${flow.id} без сделки`);
  const liability = deal.side === 'liability';
  if (flow.kind === 'principal') {
    const amount = deal.principal;
    if (liability) {
      postEntry(bank, {
        day: ctx.day, kind: 'repay_principal', memo: KIND_RU[deal.kind].principalMemo, dealId: deal.id,
        lines: [{ account: PRINCIPAL_ACCOUNT[deal.kind], amount }, { account: 'CASH', amount: amount.neg() }],
      }, ctx);
      releaseCollateral(bank, deal);
    } else if (deal.kind === 'bond_holding') {
      // погашение облигаций: деньги по номиналу, разница с балансовой стоимостью — в доходы от облигаций
      const carrying = deal.carrying;
      postEntry(bank, {
        day: ctx.day, kind: 'bond_maturity', memo: KIND_RU.bond_holding.principalMemo, dealId: deal.id,
        lines: [
          { account: 'CASH', amount },
          { account: 'BONDS', amount: carrying.neg() },
          { account: 'INC_BOND', amount: amount.minus(carrying).neg() },
        ],
      }, ctx);
      deal.carrying = ZERO;
    } else {
      postEntry(bank, {
        day: ctx.day, kind: 'receive_principal', memo: KIND_RU[deal.kind].principalMemo, dealId: deal.id,
        lines: [{ account: 'CASH', amount }, { account: PRINCIPAL_ACCOUNT[deal.kind], amount: amount.neg() }],
      }, ctx);
      if (deal.kind === 'loan') {
        releaseProvision(bank, ctx, deal);
        releaseBorrowerUsage(ctx, deal);
      }
    }
    deal.status = 'repaid';
    flow.amount = amount;
  } else if (flow.kind === 'interest') {
    const amount = unpaidInterest(deal);
    if (amount.gt(0)) {
      const lines = liability
        ? [{ account: 'ACCRUED_PAYABLE' as const, amount }, { account: 'CASH' as const, amount: amount.neg() }]
        : [{ account: 'CASH' as const, amount }, { account: 'ACCRUED_RECEIVABLE' as const, amount: amount.neg() }];
      postEntry(bank, { day: ctx.day, kind: 'pay_interest', memo: KIND_RU[deal.kind].interestMemo, dealId: deal.id, lines }, ctx);
    }
    deal.paid = deal.paid.plus(amount);
    flow.amount = amount;
  } else {
    throw new Error(`Неизвестный вид потока: ${flow.kind}`);
  }
  flow.status = 'paid';
  flow.paidDay = ctx.day;
  touchFlow(bank, flow);
  touchDeal(bank, deal);
}

/** Сколько процентов будет начислено по сделке к концу дня `throughDay` (накопленным итогом). */
export function projectedAccrual(deal: Deal, throughDay: Day): Decimal {
  if (deal.status !== 'active' || throughDay < deal.startDay) return deal.accrued;
  const last = deal.maturityDay === null ? throughDay : Math.min(throughDay, deal.maturityDay);
  const v = cumInterest(deal, last);
  return v.gt(deal.accrued) ? v : deal.accrued;
}

/** Заново строит график будущих платежей сделки (после изменения суммы или срока). Прошедшие дни не трогает. */
export function rebuildFlows(bank: BankState, ctx: GameContext, deal: Deal): void {
  cancelDealFlows(bank, deal);
  if (deal.maturityDay !== null) {
    addFlow(bank, {
      id: ctx.newId(), bankId: bank.id, dealId: deal.id, dueDay: deal.maturityDay, kind: 'principal',
      direction: deal.side === 'liability' ? 'out' : 'in', amount: deal.principal, status: 'scheduled',
      memo: KIND_RU[deal.kind].principalMemo, paidDay: null,
    });
  }
  for (const f of buildInterestFlows(deal, ctx, ctx.totalDays + ctx.config.daysInMonth)) {
    if (f.dueDay >= ctx.day) addFlow(bank, f);
  }
}

/**
 * Выделяет из сделки часть `amount` в отдельную сделку. Начисленные и выплаченные проценты делятся
 * пропорционально; проводок нет (суммы на счетах не меняются). Платежи остатка пересобираются,
 * платежи выделенной части строит вызывающий (rebuildFlows).
 */
export function splitDeal(bank: BankState, ctx: GameContext, deal: Deal, amount: Decimal): Deal {
  const total = deal.principal;
  const share = (x: Decimal) => round2(x.times(amount).div(total));
  const child: Deal = {
    ...deal, id: ctx.newId(), principal: amount, carrying: amount,
    accrued: share(deal.accrued), paid: share(deal.paid), meta: { ...deal.meta },
    fxUsd: deal.fxUsd ? share(deal.fxUsd) : null,
  };
  deal.accrued = deal.accrued.minus(child.accrued);
  deal.paid = deal.paid.minus(child.paid);
  if (deal.fxUsd && child.fxUsd) deal.fxUsd = deal.fxUsd.minus(child.fxUsd);
  deal.principal = total.minus(amount);
  deal.carrying = deal.principal;
  addDeal(bank, child);
  touchDeal(bank, deal);
  rebuildFlows(bank, ctx, deal);
  return child;
}

/** Продлевает срочную сделку на `extraDays` дней; за дни продления действует `extensionRate`. */
export function extendDeal(bank: BankState, ctx: GameContext, deal: Deal, extraDays: number, extensionRate: Decimal): void {
  if (deal.maturityDay === null) throw new Error('Сделка без срока не продлевается');
  deal.meta.extension = { fromDay: deal.maturityDay + 1, rate: extensionRate };
  deal.maturityDay += extraDays;
  // по договорённости о продлении проценты по продлённой части платятся вместе с её возвратом
  deal.interestMode = 'at_maturity';
  touchDeal(bank, deal);
  rebuildFlows(bank, ctx, deal);
}
