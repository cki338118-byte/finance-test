import Decimal from 'decimal.js';
import { ZERO, sum } from './money';
import type {
  AccountCode, BankState, CashFlow, Day, Deal, GameContext, JournalEntry, Pending, Posting,
} from './types';

export class LedgerError extends Error {}

type Kind = 'asset' | 'liability' | 'equity' | 'income' | 'expense';

export const ACCOUNT_KIND: Record<AccountCode, Kind> = {
  CASH: 'asset', BONDS: 'asset', LOANS: 'asset', INTERBANK_ASSET: 'asset', ACCRUED_RECEIVABLE: 'asset',
  LOAN_LOSS_RESERVE: 'asset', // вычитаемая статья: остаток по дебету отрицательный
  CURRENT_ACCOUNTS: 'liability', DEPOSITS_RETAIL: 'liability', DEPOSITS_CORP: 'liability',
  INTERBANK_LIAB: 'liability', BONDS_ISSUED: 'liability', REPO: 'liability', EMERGENCY: 'liability',
  ACCRUED_PAYABLE: 'liability', OPEX_PAYABLE: 'liability',
  CAPITAL_PAID: 'equity', RETAINED: 'equity',
  INC_LOAN_INTEREST: 'income', INC_BOND: 'income', INC_INTERBANK: 'income', INC_FEES: 'income', FX_RESULT: 'income',
  EXP_DEPOSIT_INTEREST: 'expense', EXP_INTERBANK_INTEREST: 'expense', EXP_BOND_INTEREST: 'expense',
  EXP_REPO: 'expense', EXP_EMERGENCY: 'expense', EXP_OPEX: 'expense', EXP_CREDIT_LOSS: 'expense', EXP_FINES: 'expense',
};

const ACCOUNTS = Object.keys(ACCOUNT_KIND) as AccountCode[];
const debitNormal = (k: Kind) => k === 'asset' || k === 'expense';

export function emptyPending(): Pending {
  return {
    entries: [], dealsNew: [], dealsTouched: new Set(), flowsNew: [], flowsTouched: new Set(),
    violationsNew: [], newsNew: [], offersTouched: new Set(), bankTouched: false,
  };
}

export function createBank(ctx: GameContext, id: string, name: string): BankState {
  return {
    id, gameId: ctx.gameId, name, status: 'active', revokedDay: null,
    emergencyStreak: 0, lowCarStreak: 0, lowCapitalStreak: 0, lastClosedDay: 0, capitalInjected: ZERO,
    entries: [], deals: [], flows: [], violations: [], offers: [], pending: emptyPending(),
  };
}

/**
 * Записывает проводку. Бросает LedgerError, если сумма строк не равна нулю или в строке больше 2 знаков.
 * Нулевые строки отбрасываются; если ничего не осталось — проводка не записывается и возвращается null.
 */
export function postEntry(
  bank: BankState,
  e: { day: Day; kind: string; memo: string; dealId?: string | null; lines: Posting[] },
  ctx: GameContext,
): JournalEntry | null {
  const lines = e.lines.filter((l) => !l.amount.isZero());
  for (const l of lines) {
    if (l.amount.decimalPlaces() > 2) throw new LedgerError(`Сумма с долями тийина: ${l.account} ${l.amount.toString()}`);
  }
  if (lines.length === 0) return null;
  const total = sum(lines.map((l) => l.amount));
  if (!total.isZero()) throw new LedgerError(`Проводка «${e.kind}» не сбалансирована: ${total.toString()}`);
  const entry: JournalEntry = {
    id: ctx.newId(), bankId: bank.id, day: e.day, kind: e.kind, memo: e.memo, dealId: e.dealId ?? null, lines,
  };
  bank.entries.push(entry);
  bank.pending.entries.push(entry);
  return entry;
}

// Проводки только добавляются, поэтому остатки считаются инкрементально и кэшируются на объекте банка.
const sumsCache = new WeakMap<BankState, { n: number; sums: Map<AccountCode, Decimal> }>();

function rawSums(bank: BankState): Map<AccountCode, Decimal> {
  let c = sumsCache.get(bank);
  if (!c) {
    c = { n: 0, sums: new Map() };
    sumsCache.set(bank, c);
  }
  while (c.n < bank.entries.length) {
    for (const l of bank.entries[c.n].lines) c.sums.set(l.account, (c.sums.get(l.account) ?? ZERO).plus(l.amount));
    c.n++;
  }
  return c.sums;
}

/**
 * Остатки по первым n проводкам банка уже посчитаны (например, при загрузке истории): берём их, а не суммируем всю
 * историю заново. Суммы должны быть получены тем же сложением строк по порядку проводок, что и здесь.
 */
export function primeBalances(bank: BankState, n: number, sums: ReadonlyMap<AccountCode, Decimal>): void {
  sumsCache.set(bank, { n, sums: new Map(sums) });
}

/** Остаток счёта в «естественном» знаке: активы и расходы — по дебету, остальное — по кредиту. */
export function balanceOf(bank: BankState, account: AccountCode): Decimal {
  const raw = rawSums(bank).get(account) ?? ZERO;
  return debitNormal(ACCOUNT_KIND[account]) ? raw : raw.neg();
}

export function balanceSheet(bank: BankState): {
  assets: Decimal; liabilities: Decimal; equity: Decimal; profit: Decimal; diff: Decimal;
} {
  let assets = ZERO, liabilities = ZERO, equity = ZERO, income = ZERO, expense = ZERO;
  for (const a of ACCOUNTS) {
    const b = balanceOf(bank, a);
    switch (ACCOUNT_KIND[a]) {
      case 'asset': assets = assets.plus(b); break;
      case 'liability': liabilities = liabilities.plus(b); break;
      case 'equity': equity = equity.plus(b); break;
      case 'income': income = income.plus(b); break;
      case 'expense': expense = expense.plus(b); break;
    }
  }
  const profit = income.minus(expense);
  return { assets, liabilities, equity, profit, diff: assets.minus(liabilities).minus(equity).minus(profit) };
}

/** Прибыль (доходы − расходы) по проводкам за дни fromDay…toDay включительно. */
export function profitBetween(bank: BankState, fromDay: Day, toDay: Day): Decimal {
  let total = ZERO;
  for (const e of bank.entries) {
    if (e.day < fromDay || e.day > toDay) continue;
    for (const l of e.lines) {
      const k = ACCOUNT_KIND[l.account];
      if (k === 'income' || k === 'expense') total = total.minus(l.amount);
    }
  }
  return total;
}

/** Глубокая копия meta сделки (Decimal неизменяем и не копируется). */
export function cloneMeta(v: unknown): unknown {
  if (Decimal.isDecimal(v)) return v; // Decimal неизменяем — можно разделять
  if (Array.isArray(v)) return v.map(cloneMeta);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, cloneMeta(x)]));
  }
  return v;
}

/** Копия состояния банка для предпросмотра: изменения копии не затрагивают оригинал. */
export function cloneBank(bank: BankState): BankState {
  const deals = bank.deals.map((d) => ({ ...d, meta: cloneMeta(d.meta) as Record<string, unknown> }));
  const flows = bank.flows.map((f) => ({ ...f }));
  const dealById = new Map(deals.map((d) => [d.id, d]));
  const flowById = new Map(flows.map((f) => [f.id, f]));
  const p = bank.pending;
  const clone: BankState = {
    ...bank,
    entries: [...bank.entries],
    deals,
    flows,
    violations: [...bank.violations],
    offers: bank.offers.map((o) => ({ ...o })),
    pending: {
      entries: [...p.entries],
      dealsNew: p.dealsNew.map((d) => dealById.get(d.id)!),
      dealsTouched: new Set(p.dealsTouched),
      flowsNew: p.flowsNew.map((f) => flowById.get(f.id)!),
      flowsTouched: new Set(p.flowsTouched),
      violationsNew: [...p.violationsNew],
      newsNew: [...p.newsNew],
      offersTouched: new Set(p.offersTouched),
      bankTouched: p.bankTouched,
    },
  };
  const sums = sumsCache.get(bank); // у копии те же проводки — остатки можно не пересчитывать
  if (sums) sumsCache.set(clone, { n: sums.n, sums: new Map(sums.sums) });
  return clone;
}

/** Отдаёт накопленные изменения (для записи в базу) и обнуляет их. */
export function drainPending(bank: BankState): Pending {
  const p = bank.pending;
  bank.pending = emptyPending();
  return p;
}

export function addDeal(bank: BankState, d: Deal): void {
  bank.deals.push(d);
  bank.pending.dealsNew.push(d);
}
export function touchDeal(bank: BankState, d: Deal): void {
  if (!bank.pending.dealsNew.includes(d)) bank.pending.dealsTouched.add(d.id);
}
export function addFlow(bank: BankState, f: CashFlow): void {
  bank.flows.push(f);
  bank.pending.flowsNew.push(f);
}
export function touchFlow(bank: BankState, f: CashFlow): void {
  if (!bank.pending.flowsNew.includes(f)) bank.pending.flowsTouched.add(f.id);
}
export function findDeal(bank: BankState, id: string): Deal | undefined {
  return bank.deals.find((d) => d.id === id);
}
