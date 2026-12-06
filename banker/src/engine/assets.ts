import Decimal from 'decimal.js';
import { cancelDealFlows, KIND_RU, buildInterestFlows, unpaidInterest } from './deals';
import { addDeal, addFlow, postEntry, touchDeal, touchFlow } from './ledger';
import { D, ZERO, round2 } from './money';
import type {
  BankState, Borrower, Day, Deal, GameConfig, GameContext, InterestMode, Rating,
} from './types';

/** Максимальная ставка, которую заёмщик готов платить: база по его рейтингу + сдвиг рынка. */
export function maxBorrowerRate(b: Borrower, ctx: GameContext): Decimal {
  return b.maxRateBase.plus(ctx.market.baseShift);
}

/** Ожидаемые потери: сумма × PD за месяц × срок / дней в месяце × LGD по обеспечению. */
export function expectedLoss(amount: Decimal, termDays: number, rating: Rating | string, collateral: string, cfg: GameConfig): Decimal {
  const pd = cfg.pdPerMonth[rating as Rating];
  const lgd = cfg.lgd[collateral];
  if (!pd || !lgd) throw new Error(`Нет PD/LGD для ${rating}/${collateral}`);
  return round2(amount.times(pd).times(termDays).div(cfg.daysInMonth).times(lgd));
}

function adjustUsage(ctx: GameContext, borrowerId: string, delta: Decimal): void {
  const cur = ctx.borrowerUsage[borrowerId] ?? ZERO;
  const next = cur.plus(delta);
  ctx.borrowerUsage[borrowerId] = next.lt(0) ? ZERO : next;
}

/** Освобождает спрос заёмщика после погашения/дефолта кредита (вызывается и из deals.settleFlow). */
export function releaseBorrowerUsage(ctx: GameContext, deal: Deal): void {
  if (deal.kind === 'loan' && deal.counterpartyId) adjustUsage(ctx, deal.counterpartyId, deal.principal.neg());
}

export function openLoan(
  bank: BankState,
  ctx: GameContext,
  p: {
    borrowerId: string; loanType: string; amount: Decimal; rate: Decimal; termDays: number;
    collateral: string; paymentMode: InterestMode; rating: Rating;
  },
): Deal {
  const cfg = ctx.config;
  const startDay = ctx.day;
  const maturityDay = startDay + p.termDays - 1;
  const fee = round2(p.amount.times(cfg.loanTypes[p.loanType]?.fee ?? ZERO));
  const provision = expectedLoss(p.amount, p.termDays, p.rating, p.collateral, cfg);
  const deal: Deal = {
    id: ctx.newId(), bankId: bank.id, kind: 'loan', side: 'asset', counterpartyId: p.borrowerId,
    principal: p.amount, fxUsd: null, rate: p.rate, startDay, maturityDay, interestMode: p.paymentMode,
    accrued: ZERO, paid: ZERO, accrualThrough: startDay - 1, status: 'active', carrying: p.amount,
    meta: { borrowerId: p.borrowerId, loanType: p.loanType, rating: p.rating, collateral: p.collateral, provision, fee },
  };
  postEntry(bank, {
    day: startDay, kind: 'open_loan', memo: 'Выдан кредит', dealId: deal.id,
    lines: [{ account: 'LOANS', amount: p.amount }, { account: 'CASH', amount: p.amount.neg() }],
  }, ctx);
  postEntry(bank, {
    day: startDay, kind: 'loan_fee', memo: 'Комиссия за выдачу кредита', dealId: deal.id,
    lines: [{ account: 'CASH', amount: fee }, { account: 'INC_FEES', amount: fee.neg() }],
  }, ctx);
  postEntry(bank, {
    day: startDay, kind: 'loan_provision', memo: 'Резерв под ожидаемые потери', dealId: deal.id,
    lines: [{ account: 'EXP_CREDIT_LOSS', amount: provision }, { account: 'LOAN_LOSS_RESERVE', amount: provision.neg() }],
  }, ctx);
  addDeal(bank, deal);
  addFlow(bank, {
    id: ctx.newId(), bankId: bank.id, dealId: deal.id, dueDay: maturityDay, kind: 'principal', direction: 'in',
    amount: p.amount, status: 'scheduled', memo: KIND_RU.loan.principalMemo, paidDay: null,
  });
  for (const f of buildInterestFlows(deal, ctx, ctx.totalDays + cfg.daysInMonth)) addFlow(bank, f);
  adjustUsage(ctx, p.borrowerId, p.amount);
  return deal;
}

/** Возвращает резерв, который был создан при выдаче кредита (при полном погашении). */
export function releaseProvision(bank: BankState, ctx: GameContext, deal: Deal): void {
  const v = (deal.meta.provision as Decimal | undefined) ?? ZERO;
  if (v.isZero()) return;
  postEntry(bank, {
    day: ctx.day, kind: 'provision_release', memo: 'Возврат резерва по кредиту', dealId: deal.id,
    lines: [{ account: 'LOAN_LOSS_RESERVE', amount: v }, { account: 'EXP_CREDIT_LOSS', amount: v.neg() }],
  }, ctx);
  deal.meta.provision = ZERO;
  touchDeal(bank, deal);
}

/** Дефолт заёмщика: потеря = основной долг × LGD; остальное возвращено (реализация залога). */
export function defaultLoan(bank: BankState, ctx: GameContext, deal: Deal): { lost: Decimal; recovered: Decimal } {
  const lgd = ctx.config.lgd[deal.meta.collateral as string] ?? ctx.config.lgd.none;
  const P = deal.principal;
  const lost = round2(P.times(lgd));
  const recovered = P.minus(lost);
  const V = (deal.meta.provision as Decimal | undefined) ?? ZERO;
  postEntry(bank, {
    day: ctx.day, kind: 'loan_default', memo: 'Дефолт заёмщика', dealId: deal.id,
    lines: [
      { account: 'CASH', amount: recovered },
      { account: 'LOAN_LOSS_RESERVE', amount: V },
      { account: 'EXP_CREDIT_LOSS', amount: lost.minus(V) },
      { account: 'LOANS', amount: P.neg() },
    ],
  }, ctx);
  const unpaid = unpaidInterest(deal);
  if (unpaid.gt(0)) {
    postEntry(bank, {
      day: ctx.day, kind: 'interest_writeoff', memo: 'Списаны начисленные проценты', dealId: deal.id,
      lines: [{ account: 'EXP_CREDIT_LOSS', amount: unpaid }, { account: 'ACCRUED_RECEIVABLE', amount: unpaid.neg() }],
    }, ctx);
    deal.meta.interestWrittenOff = ((deal.meta.interestWrittenOff as Decimal | undefined) ?? ZERO).plus(unpaid);
  }
  releaseBorrowerUsage(ctx, deal);
  deal.meta.provision = ZERO;
  deal.status = 'defaulted';
  cancelDealFlows(bank, deal);
  touchDeal(bank, deal);
  return { lost, recovered };
}

/** Досрочное погашение: заёмщик возвращает основной долг и начисленные проценты. */
export function prepayLoan(bank: BankState, ctx: GameContext, deal: Deal): void {
  const P = deal.principal;
  const U = unpaidInterest(deal);
  postEntry(bank, {
    day: ctx.day, kind: 'loan_prepay', memo: 'Досрочное погашение кредита', dealId: deal.id,
    lines: [
      { account: 'CASH', amount: P.plus(U) },
      { account: 'LOANS', amount: P.neg() },
      { account: 'ACCRUED_RECEIVABLE', amount: U.neg() },
    ],
  }, ctx);
  deal.paid = deal.paid.plus(U);
  releaseProvision(bank, ctx, deal);
  releaseBorrowerUsage(ctx, deal);
  deal.status = 'repaid';
  cancelDealFlows(bank, deal);
  touchDeal(bank, deal);
}

export function openInterbankLend(
  bank: BankState,
  ctx: GameContext,
  p: { counterpartyId: string; amount: Decimal; rate: Decimal; termDays: number },
): Deal {
  const startDay = ctx.day;
  const maturityDay = startDay + p.termDays - 1;
  const deal: Deal = {
    id: ctx.newId(), bankId: bank.id, kind: 'interbank_lend', side: 'asset', counterpartyId: p.counterpartyId,
    principal: p.amount, fxUsd: null, rate: p.rate, startDay, maturityDay, interestMode: 'at_maturity',
    accrued: ZERO, paid: ZERO, accrualThrough: startDay - 1, status: 'active', carrying: p.amount, meta: {},
  };
  postEntry(bank, {
    day: startDay, kind: 'open_interbank_lend', memo: 'Размещено на межбанковском рынке', dealId: deal.id,
    lines: [{ account: 'INTERBANK_ASSET', amount: p.amount }, { account: 'CASH', amount: p.amount.neg() }],
  }, ctx);
  addDeal(bank, deal);
  addFlow(bank, {
    id: ctx.newId(), bankId: bank.id, dealId: deal.id, dueDay: maturityDay, kind: 'principal', direction: 'in',
    amount: p.amount, status: 'scheduled', memo: KIND_RU.interbank_lend.principalMemo, paidDay: null,
  });
  for (const f of buildInterestFlows(deal, ctx, ctx.totalDays + ctx.config.daysInMonth)) addFlow(bank, f);
  return deal;
}

// ---------- Облигации ----------

/** Цена бескупонной облигации: номинал / (1 + доходность × дни / 365). */
export function bondPrice(face: Decimal, yieldRate: Decimal, remainingDays: number): Decimal {
  if (remainingDays <= 0) return face;
  return round2(face.div(D(1).plus(yieldRate.times(remainingDays).div(365))));
}

/** Доходность гособлигаций: база + сдвиг рынка + надбавка за срок (до 60 дней). */
export function govYield(ctx: GameContext, remainingDays: number): Decimal {
  const r = ctx.config.rates;
  const slope = r.govSlope.times(Math.min(Math.max(remainingDays, 0), 60)).div(60);
  return r.govBase.plus(ctx.market.baseShift).plus(slope);
}

export function buyBond(bank: BankState, ctx: GameContext, face: Decimal, termDays: number): Deal {
  const startDay = ctx.day;
  const maturityDay = startDay + termDays - 1;
  const price = bondPrice(face, govYield(ctx, termDays), termDays);
  const lot: Deal = {
    id: ctx.newId(), bankId: bank.id, kind: 'bond_holding', side: 'asset', counterpartyId: 'market',
    principal: face, fxUsd: null, rate: ZERO, startDay, maturityDay, interestMode: 'at_maturity',
    accrued: ZERO, paid: ZERO, accrualThrough: startDay - 1, status: 'active', carrying: price,
    meta: { encumbered: ZERO, purchasePrice: price },
  };
  postEntry(bank, {
    day: startDay, kind: 'buy_bond', memo: 'Куплены облигации', dealId: lot.id,
    lines: [{ account: 'BONDS', amount: price }, { account: 'CASH', amount: price.neg() }],
  }, ctx);
  addDeal(bank, lot);
  addFlow(bank, {
    id: ctx.newId(), bankId: bank.id, dealId: lot.id, dueDay: maturityDay, kind: 'principal', direction: 'in',
    amount: face, status: 'scheduled', memo: KIND_RU.bond_holding.principalMemo, paidDay: null,
  });
  return lot;
}

export const encumberedOf = (lot: Deal): Decimal => (lot.meta.encumbered as Decimal | undefined) ?? ZERO;

/** Часть балансовой стоимости лота, не заложенная по РЕПО. */
export const freeCarrying = (lot: Deal): Decimal =>
  lot.principal.isZero() ? ZERO : round2(lot.carrying.times(lot.principal.minus(encumberedOf(lot))).div(lot.principal));

/** Балансовая стоимость всех незаложенных облигаций. */
export function freeBondValue(bank: BankState): Decimal {
  return bank.deals
    .filter((d) => d.kind === 'bond_holding' && d.status === 'active')
    .reduce((s, d) => s.plus(freeCarrying(d)), ZERO);
}

/** Номинал облигаций, не заложенных по РЕПО. */
export function freeBondFace(bank: BankState): Decimal {
  return bank.deals
    .filter((d) => d.kind === 'bond_holding' && d.status === 'active')
    .reduce((s, d) => s.plus(d.principal).minus(encumberedOf(d)), ZERO);
}

/** Продаёт часть лота по рыночной цене минус спред. Заложенные облигации продать нельзя. */
export function sellBond(bank: BankState, ctx: GameContext, lot: Deal, face: Decimal): { proceeds: Decimal } {
  if (face.lte(0) || face.gt(lot.principal.minus(encumberedOf(lot)))) {
    throw new Error('Недостаточно свободных облигаций для продажи');
  }
  const rem = (lot.maturityDay as Day) - ctx.day + 1;
  const market = bondPrice(face, govYield(ctx, rem), rem);
  const proceeds = round2(market.times(D(1).minus(ctx.config.rates.bondSellSpread)));
  const carryPart = face.eq(lot.principal) ? lot.carrying : round2(lot.carrying.times(face).div(lot.principal));
  postEntry(bank, {
    day: ctx.day, kind: 'sell_bond', memo: 'Продажа облигаций', dealId: lot.id,
    lines: [
      { account: 'CASH', amount: proceeds },
      { account: 'BONDS', amount: carryPart.neg() },
      { account: 'INC_BOND', amount: proceeds.minus(carryPart).neg() },
    ],
  }, ctx);
  lot.principal = lot.principal.minus(face);
  lot.carrying = lot.carrying.minus(carryPart);
  if (lot.principal.isZero()) {
    lot.status = 'repaid';
    cancelDealFlows(bank, lot);
  } else {
    for (const f of bank.flows.filter((x) => x.dealId === lot.id && x.status === 'scheduled' && x.kind === 'principal')) {
      f.amount = lot.principal;
      touchFlow(bank, f);
    }
  }
  touchDeal(bank, lot);
  return { proceeds };
}

/** Переоценка лотов по текущей доходности на конец дня `day`; разница — в доходы от облигаций. */
export function markBonds(bank: BankState, ctx: GameContext, day: Day): Decimal {
  let total = ZERO;
  for (const lot of bank.deals) {
    // день startDay − 1 — утренняя переоценка лота, купленного сегодня (например, после события на рынке)
    if (lot.kind !== 'bond_holding' || lot.status !== 'active' || day < lot.startDay - 1) continue;
    const rem = Math.max((lot.maturityDay as Day) - day, 0);
    const target = bondPrice(lot.principal, govYield(ctx, rem), rem);
    const delta = target.minus(lot.carrying);
    if (delta.isZero()) continue;
    postEntry(bank, {
      day, kind: 'mark_bond', memo: 'Переоценка облигаций', dealId: lot.id,
      lines: [{ account: 'BONDS', amount: delta }, { account: 'INC_BOND', amount: delta.neg() }],
    }, ctx);
    lot.carrying = target;
    touchDeal(bank, lot);
    total = total.plus(delta);
  }
  return total;
}
