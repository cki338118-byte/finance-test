import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import { defaultConfig, mergeConfig } from '../engine/config';
import { defaultOptions, mergeOptions } from '../engine/gameOptions';
import { drainPending, emptyPending } from '../engine/ledger';
import { D } from '../engine/money';
import type {
  BankState, Borrower, CashFlow, Deal, GameContext, JournalEntry, Offer, Posting, Violation, AccountCode,
} from '../engine/types';
import type { Sql } from './db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const dec = (v: unknown): Decimal => D(v as string);
const decOrNull = (v: unknown): Decimal | null => (v === null || v === undefined ? null : D(v as string));

/** Игра: настройки (по умолчанию + изменения), рынок, курс, заёмщики и занятый спрос заёмщиков по всем банкам. */
export async function loadGame(q: Sql, gameId: string, opts: { lock?: 'share' | 'update' } = {}): Promise<GameContext> {
  const rows: Row[] = opts.lock === 'update'
    ? await q`select * from banker.games where id = ${gameId} for update`
    : opts.lock === 'share'
      ? await q`select * from banker.games where id = ${gameId} for share`
      : await q`select * from banker.games where id = ${gameId}`;
  const g = rows[0];
  if (!g) throw new Error('Игра не найдена');
  const borrowerRows: Row[] = await q`select * from banker.borrowers where game_id = ${gameId} order by id`;
  const usageRows: Row[] = await q`
    select d.counterparty_id, sum(d.principal)::text as used
    from banker.deals d join banker.banks b on b.id = d.bank_id
    where b.game_id = ${gameId} and d.kind = 'loan' and d.status = 'active'
    group by d.counterparty_id`;
  const borrowers: Borrower[] = borrowerRows.map((b) => ({
    id: b.id, name: b.name, sector: b.sector, rating: b.rating, demandLimit: dec(b.demand_limit),
    collaterals: b.collaterals, loanTypes: b.loan_types, maxRateBase: dec(b.max_rate_base),
  }));
  const borrowerUsage: Record<string, Decimal> = {};
  for (const u of usageRows) borrowerUsage[u.counterparty_id] = dec(u.used);
  return {
    gameId, day: g.current_day, totalDays: g.total_days, status: g.status,
    config: mergeConfig(defaultConfig(), g.config), fxRate: dec(g.fx_rate),
    market: { baseShift: dec(g.market.baseShift), crisis: !!g.market.crisis, depositCapacityFactor: dec(g.market.depositCapacityFactor) },
    options: mergeOptions(defaultOptions(), g.options), borrowers, borrowerUsage, seed: g.seed, newId: randomUUID,
  };
}

function reviveMeta(meta: Row): Record<string, unknown> {
  const out: Record<string, unknown> = { ...meta };
  for (const k of ['provision', 'encumbered', 'purchasePrice', 'interestWrittenOff', 'fee']) {
    if (typeof out[k] === 'string') out[k] = D(out[k] as string);
  }
  if (Array.isArray(out.collateral)) {
    out.collateral = (out.collateral as Row[]).map((c) => ({ lotId: c.lotId, face: D(c.face) }));
  }
  if (out.extension && typeof out.extension === 'object') {
    const e = out.extension as Row;
    out.extension = { fromDay: e.fromDay, rate: D(e.rate) };
  }
  return out;
}

/** Банк целиком: проводки, сделки, платежи, нарушения, предложения. Старайтесь вызывать с lock: true внутри транзакции. */
export async function loadBank(q: Sql, bankId: string, opts: { lock?: boolean } = {}): Promise<BankState> {
  const rows: Row[] = opts.lock
    ? await q`select * from banker.banks where id = ${bankId} for update`
    : await q`select * from banker.banks where id = ${bankId}`;
  const b = rows[0];
  if (!b) throw new Error('Банк не найден');

  const lineRows: Row[] = await q`
    select e.id, e.day, e.kind, e.memo, e.deal_id, l.account, l.amount::text as amount
    from banker.entries e join banker.entry_lines l on l.entry_id = e.id
    where e.bank_id = ${bankId} order by e.seq, l.line_no`;
  const entries: JournalEntry[] = [];
  let cur: JournalEntry | null = null;
  for (const r of lineRows) {
    if (!cur || cur.id !== r.id) {
      cur = { id: r.id, bankId, day: r.day, kind: r.kind, memo: r.memo, dealId: r.deal_id, lines: [] };
      entries.push(cur);
    }
    cur.lines.push({ account: r.account as AccountCode, amount: dec(r.amount) } as Posting);
  }

  const dealRows: Row[] = await q`select * from banker.deals where bank_id = ${bankId} order by id`;
  const deals: Deal[] = dealRows.map((d) => ({
    id: d.id, bankId, kind: d.kind, side: d.side, counterpartyId: d.counterparty_id, principal: dec(d.principal),
    fxUsd: decOrNull(d.fx_usd), rate: dec(d.rate), startDay: d.start_day, maturityDay: d.maturity_day,
    interestMode: d.interest_mode, accrued: dec(d.accrued), paid: dec(d.paid), accrualThrough: d.accrual_through,
    status: d.status, carrying: dec(d.carrying), meta: reviveMeta(d.meta),
  }));
  const flowRows: Row[] = await q`select * from banker.cash_flows where bank_id = ${bankId} order by due_day, id`;
  const flows: CashFlow[] = flowRows.map((f) => ({
    id: f.id, bankId, dealId: f.deal_id, dueDay: f.due_day, kind: f.kind, direction: f.direction,
    amount: dec(f.amount), status: f.status, memo: f.memo, paidDay: f.paid_day,
  }));
  const vioRows: Row[] = await q`select * from banker.violations where bank_id = ${bankId} order by day, id`;
  const violations: Violation[] = vioRows.map((v) => ({
    id: v.id, bankId, day: v.day, norm: v.norm, value: decOrNull(v.value), limit: dec(v.limit_value),
    shortfall: dec(v.shortfall), fine: dec(v.fine), reason: v.reason,
  }));
  const offerRows: Row[] = await q`select * from banker.offers where bank_id = ${bankId} order by id`;
  const offers: Offer[] = offerRows.map((o) => ({
    id: o.id, bankId, kind: o.kind, amount: dec(o.amount), termDays: o.term_days, rate: dec(o.rate),
    expiresDay: o.expires_day, status: o.status,
  }));

  return {
    id: b.id, gameId: b.game_id, name: b.name, status: b.status, revokedDay: b.revoked_day,
    emergencyStreak: b.emergency_streak, lowCarStreak: b.low_car_streak, lastClosedDay: b.last_closed_day,
    capitalInjected: dec(b.capital_injected), entries, deals, flows, violations, offers, pending: emptyPending(),
  };
}

const money = (d: Decimal) => d.toFixed(2);

/** Записывает накопленные изменения банка (bank.pending) и обнуляет их. Вызывать внутри транзакции. */
export async function saveBank(tx: Sql, bank: BankState): Promise<void> {
  const p = drainPending(bank);
  const dealRow = (d: Deal) => ({
    id: d.id, bank_id: bank.id, kind: d.kind, side: d.side, counterparty_id: d.counterpartyId, principal: money(d.principal),
    fx_usd: d.fxUsd ? money(d.fxUsd) : null, rate: d.rate.toFixed(8), start_day: d.startDay, maturity_day: d.maturityDay,
    interest_mode: d.interestMode, accrued: money(d.accrued), paid: money(d.paid), accrual_through: d.accrualThrough,
    status: d.status, carrying: money(d.carrying), meta: tx.json(JSON.parse(JSON.stringify(d.meta))),
  });

  if (p.bankTouched) {
    await tx`update banker.banks set status = ${bank.status}, revoked_day = ${bank.revokedDay}, emergency_streak = ${bank.emergencyStreak},
      low_car_streak = ${bank.lowCarStreak}, last_closed_day = ${bank.lastClosedDay}, capital_injected = ${money(bank.capitalInjected)}
      where id = ${bank.id}`;
  }
  if (p.dealsNew.length) {
    await tx`insert into banker.deals ${tx(p.dealsNew.map(dealRow), 'id', 'bank_id', 'kind', 'side', 'counterparty_id', 'principal', 'fx_usd', 'rate',
      'start_day', 'maturity_day', 'interest_mode', 'accrued', 'paid', 'accrual_through', 'status', 'carrying', 'meta')}`;
  }
  for (const id of p.dealsTouched) {
    const d = bank.deals.find((x) => x.id === id);
    if (!d) continue;
    const r = dealRow(d);
    await tx`update banker.deals set principal = ${r.principal}, fx_usd = ${r.fx_usd}, rate = ${r.rate}, maturity_day = ${r.maturity_day},
      interest_mode = ${r.interest_mode}, accrued = ${r.accrued}, paid = ${r.paid}, accrual_through = ${r.accrual_through},
      status = ${r.status}, carrying = ${r.carrying}, meta = ${r.meta} where id = ${id}`;
  }
  if (p.flowsNew.length) {
    await tx`insert into banker.cash_flows ${tx(p.flowsNew.map((f) => ({
      id: f.id, bank_id: bank.id, deal_id: f.dealId, due_day: f.dueDay, kind: f.kind, direction: f.direction,
      amount: money(f.amount), status: f.status, memo: f.memo, paid_day: f.paidDay,
    })), 'id', 'bank_id', 'deal_id', 'due_day', 'kind', 'direction', 'amount', 'status', 'memo', 'paid_day')}`;
  }
  for (const id of p.flowsTouched) {
    const f = bank.flows.find((x) => x.id === id);
    if (!f) continue;
    await tx`update banker.cash_flows set amount = ${money(f.amount)}, status = ${f.status}, paid_day = ${f.paidDay}, due_day = ${f.dueDay} where id = ${id}`;
  }
  if (p.entries.length) {
    await tx`insert into banker.entries ${tx(p.entries.map((e) => ({
      id: e.id, bank_id: bank.id, day: e.day, kind: e.kind, memo: e.memo, deal_id: e.dealId,
    })), 'id', 'bank_id', 'day', 'kind', 'memo', 'deal_id')}`;
    await tx`insert into banker.entry_lines ${tx(p.entries.flatMap((e) => e.lines.map((l, i) => ({
      entry_id: e.id, line_no: i + 1, account: l.account, amount: money(l.amount),
    }))), 'entry_id', 'line_no', 'account', 'amount')}`;
  }
  if (p.violationsNew.length) {
    await tx`insert into banker.violations ${tx(p.violationsNew.map((v) => ({
      id: v.id, bank_id: bank.id, day: v.day, norm: v.norm, value: v.value ? v.value.toFixed(8) : null,
      limit_value: v.limit.toFixed(8), shortfall: money(v.shortfall), fine: money(v.fine), reason: v.reason,
    })), 'id', 'bank_id', 'day', 'norm', 'value', 'limit_value', 'shortfall', 'fine', 'reason')}`;
  }
  for (const id of p.offersTouched) {
    const o = bank.offers.find((x) => x.id === id);
    if (!o) continue;
    await tx`insert into banker.offers (id, bank_id, kind, amount, term_days, rate, expires_day, status)
      values (${o.id}, ${bank.id}, ${o.kind}, ${money(o.amount)}, ${o.termDays}, ${o.rate.toFixed(8)}, ${o.expiresDay}, ${o.status})
      on conflict (id) do update set status = excluded.status`;
  }
  if (p.newsNew.length) {
    await tx`insert into banker.news ${tx(p.newsNew.map((n) => ({
      game_id: n.gameId, bank_id: n.bankId, day: n.day, kind: n.kind, text: n.text,
    })), 'game_id', 'bank_id', 'day', 'kind', 'text')}`;
  }
}
