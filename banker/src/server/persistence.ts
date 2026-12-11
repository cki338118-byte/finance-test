import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import { defaultConfig, mergeConfig } from '../engine/config';
import { defaultOptions, mergeOptions } from '../engine/gameOptions';
import { cloneMeta, drainPending, emptyPending, primeBalances } from '../engine/ledger';
import { D, ZERO } from '../engine/money';
import type {
  BankState, Borrower, CashFlow, Deal, GameContext, JournalEntry, Offer, Posting, Violation, AccountCode,
} from '../engine/types';
import type { Sql } from './db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const dec = (v: unknown): Decimal => D(v as string);
const decOrNull = (v: unknown): Decimal | null => (v === null || v === undefined ? null : D(v as string));

/** Игра: настройки (по умолчанию + изменения), рынок, курс, заёмщики и занятый спрос заёмщиков по всем банкам. */
export async function loadGame(q: Sql, gameId: string, opts: { lock?: 'share' | 'update' } = {}): Promise<GameContext> {
  // с блокировкой — сначала строка игры, потом остальное; без блокировки три запроса уходят разом
  const locked = opts.lock === 'update'
    ? ((await q`select * from banker.games where id = ${gameId} for update`) as unknown as Row[])
    : opts.lock === 'share'
      ? ((await q`select * from banker.games where id = ${gameId} for share`) as unknown as Row[])
      : null;
  const [rows, borrowerRows, usageRows] = await Promise.all([
    locked ?? q`select * from banker.games where id = ${gameId}`,
    q`select * from banker.borrowers where game_id = ${gameId} order by id`,
    q`
    select d.counterparty_id, sum(d.principal)::text as used
    from banker.deals d join banker.banks b on b.id = d.bank_id
    where b.game_id = ${gameId} and d.kind = 'loan' and d.status = 'active'
    group by d.counterparty_id`,
  ]) as [Row[], Row[], Row[]];
  const g = rows[0];
  if (!g) throw new Error('Игра не найдена');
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

// ---------------------------------------------------------------- история проводок в памяти

/**
 * Книга проводок только растёт: проводки не меняются и не удаляются, а новые пишет только saveBank под блокировкой
 * строки банка. Поэтому история банка держится в памяти процесса, а из базы догружаются только проводки с номером
 * больше последнего известного — вместо всей истории на каждый запрос. В том же запросе (один снимок базы) читается
 * общее число проводок банка: если история в памяти с ним не сходится, она перечитывается целиком. Проводки
 * в памяти заморожены, каждый загруженный банк получает свою копию списка; остатки счетов считаются вместе с историей
 * в том же порядке, что и в движке, поэтому совпадают до копейки.
 */
interface Journal { entries: JournalEntry[]; lastSeq: string; sums: Map<AccountCode, Decimal> }
const JOURNAL_LIMIT = 150_000; // проводок на процесс (≈ 150 МБ); старые банки вытесняются
const journals = new Map<string, Journal>();
let journalSize = 0;

function remember(bankId: string, j: Journal): void {
  const old = journals.get(bankId);
  if (old) { journalSize -= old.entries.length; journals.delete(bankId); }
  journals.set(bankId, j); // в конец: недавно использованный
  journalSize += j.entries.length;
  for (const [id, x] of journals) {
    if (journalSize <= JOURNAL_LIMIT || id === bankId) break;
    journals.delete(id);
    journalSize -= x.entries.length;
  }
}

/**
 * Добавляет проводки к истории: одна строка запроса — одна проводка, её строки (счета и суммы) пришли массивами
 * по порядку номеров строк. Проводки идут по номеру и замораживаются.
 */
function appendRows(bankId: string, j: Journal, rows: Row[]): void {
  for (const r of rows) {
    const accounts = r.accounts as string[];
    const amounts = r.amounts as string[];
    const lines: Posting[] = accounts.map((a, i) => Object.freeze({ account: a as AccountCode, amount: dec(amounts[i]) }) as Posting);
    for (const l of lines) j.sums.set(l.account, (j.sums.get(l.account) ?? ZERO).plus(l.amount));
    Object.freeze(lines);
    j.entries.push(Object.freeze({ id: r.id, bankId, day: r.day, kind: r.kind, memo: r.memo, dealId: r.deal_id, lines }));
    j.lastSeq = String(r.seq);
  }
}

/** Вся история банка одним запросом. */
async function readJournal(q: Sql, bankId: string): Promise<Journal> {
  // строки проводки — массивами: данные самой проводки (номер, описание, ссылки) не повторяются на каждой строке
  const rows: Row[] = await q`
    select e.seq::text as seq, e.id, e.day, e.kind, e.memo, e.deal_id,
      array_agg(l.account order by l.line_no) as accounts, array_agg(l.amount::text order by l.line_no) as amounts
    from banker.entries e join banker.entry_lines l on l.entry_id = e.id
    where e.bank_id = ${bankId} group by e.id order by e.seq`;
  const j: Journal = { entries: [], lastSeq: '0', sums: new Map() };
  appendRows(bankId, j, rows);
  return j;
}

/** История банка: из памяти с догрузкой новых проводок или (fresh / нет в памяти / не сходится) целиком из базы. */
async function journalOf(q: Sql, bankId: string, fresh: boolean): Promise<Journal> {
  const known = fresh ? undefined : journals.get(bankId);
  if (!known) {
    const j = await readJournal(q, bankId);
    if (!fresh) remember(bankId, j);
    return j;
  }
  // новые проводки и общее число — одним запросом, то есть по одному снимку базы
  const rows: Row[] = await q`
    select t.total, x.seq, x.id, x.day, x.kind, x.memo, x.deal_id, x.accounts, x.amounts
    from (select count(*)::int as total from banker.entries where bank_id = ${bankId}) t
    left join lateral (
      select e.seq, e.id, e.day, e.kind, e.memo, e.deal_id,
        array_agg(l.account order by l.line_no) as accounts, array_agg(l.amount::text order by l.line_no) as amounts
      from banker.entries e join banker.entry_lines l on l.entry_id = e.id
      where e.bank_id = ${bankId} and e.seq > ${known.lastSeq}::bigint
      group by e.id
    ) x on true
    order by x.seq`;
  const total = rows.length ? (rows[0].total as number) : 0;
  const delta: Row[] = rows.filter((r) => r.seq !== null);
  const added = delta.length;
  if (known.entries.length + added !== total) {
    const j = await readJournal(q, bankId); // история в памяти не сходится с базой — перечитываем целиком
    remember(bankId, j);
    return j;
  }
  if (added) {
    const j: Journal = { entries: known.entries.slice(), lastSeq: known.lastSeq, sums: new Map(known.sums) };
    appendRows(bankId, j, delta);
    remember(bankId, j);
    return j;
  }
  remember(bankId, known);
  return known;
}

/** Остатки счетов по всей истории проводок банка — из памяти сервера с догрузкой новых проводок (только чтение). */
export async function journalSums(q: Sql, bankId: string): Promise<ReadonlyMap<AccountCode, Decimal>> {
  return (await journalOf(q, bankId, false)).sums;
}

// ---------------------------------------------------------------- состояние банка в памяти

/**
 * Сделки, платежи, нарушения и предложения банка меняет только saveBank, и каждая запись даёт строке банка новый номер
 * версии из последовательности (номера не повторяются, даже если транзакция откатилась). Поэтому разобранное состояние
 * держится в памяти под номером версии и перечитывается, только когда номер в строке банка другой. Версия 0 — «неизвестно»
 * (банк записан прежней версией сайта): такое состояние в память не кладётся. Наружу всегда отдаются копии.
 */
interface Snapshot { version: string; deals: Deal[]; flows: CashFlow[]; violations: Violation[]; offers: Offer[] }
const SNAPSHOT_LIMIT = 1000;
const snapshots = new Map<string, Snapshot>();

function rememberSnapshot(bankId: string, s: Snapshot): void {
  snapshots.delete(bankId);
  snapshots.set(bankId, s);
  if (snapshots.size > SNAPSHOT_LIMIT) snapshots.delete(snapshots.keys().next().value as string);
}

const copyOf = (s: Snapshot): Omit<Snapshot, 'version'> => ({
  deals: s.deals.map((d) => ({ ...d, meta: cloneMeta(d.meta) as Record<string, unknown> })),
  flows: s.flows.map((f) => ({ ...f })),
  violations: s.violations.map((v) => ({ ...v })),
  offers: s.offers.map((o) => ({ ...o })),
});

/** Сделки, платежи, нарушения и предложения банка — из базы, разобранные. */
async function readState(q: Sql, bankId: string): Promise<Omit<Snapshot, 'version'>> {
  // только нужные столбцы (без bank_id в каждой строке): меньше данных из базы на каждое перечитывание
  const [dealRows, flowRows, vioRows, offerRows] = await Promise.all([
    q`select id, kind, side, counterparty_id, principal, fx_usd, rate, start_day, maturity_day, interest_mode, accrued, paid,
        accrual_through, status, carrying, meta
      from banker.deals where bank_id = ${bankId} order by id`,
    q`select id, deal_id, due_day, kind, direction, amount, status, memo, paid_day from banker.cash_flows where bank_id = ${bankId} order by due_day, id`,
    q`select id, day, norm, value, limit_value, shortfall, fine, reason from banker.violations where bank_id = ${bankId} order by day, id`,
    q`select id, kind, amount, term_days, rate, expires_day, status from banker.offers where bank_id = ${bankId} order by id`,
  ]) as [Row[], Row[], Row[], Row[]];
  return {
    deals: dealRows.map((d) => ({
      id: d.id, bankId, kind: d.kind, side: d.side, counterpartyId: d.counterparty_id, principal: dec(d.principal),
      fxUsd: decOrNull(d.fx_usd), rate: dec(d.rate), startDay: d.start_day, maturityDay: d.maturity_day,
      interestMode: d.interest_mode, accrued: dec(d.accrued), paid: dec(d.paid), accrualThrough: d.accrual_through,
      status: d.status, carrying: dec(d.carrying), meta: reviveMeta(d.meta),
    })),
    flows: flowRows.map((f) => ({
      id: f.id, bankId, dealId: f.deal_id, dueDay: f.due_day, kind: f.kind, direction: f.direction,
      amount: dec(f.amount), status: f.status, memo: f.memo, paidDay: f.paid_day,
    })),
    violations: vioRows.map((v) => ({
      id: v.id, bankId, day: v.day, norm: v.norm, value: decOrNull(v.value), limit: dec(v.limit_value),
      shortfall: dec(v.shortfall), fine: dec(v.fine), reason: v.reason,
    })),
    offers: offerRows.map((o) => ({
      id: o.id, bankId, kind: o.kind, amount: dec(o.amount), termDays: o.term_days, rate: dec(o.rate),
      expiresDay: o.expires_day, status: o.status,
    })),
  };
}

/** Столбцы строки банка, нужные состоянию (без пароля: он здесь не нужен и не должен лишний раз ходить по сети). */
const BANK_COLUMNS = ['id', 'game_id', 'name', 'status', 'revoked_day', 'emergency_streak', 'low_car_streak', 'low_capital_streak', 'last_closed_day', 'capital_injected', 'version'];

/**
 * Одно перечитывание на версию: если несколько запросов одной команды сразу после изменения банка застали одну и ту же
 * новую версию, состояние читается из базы один раз, остальные ждут тот же результат. Ключ — банк и номер версии,
 * поэтому к уже идущему чтению присоединяются только запросы, увидевшие ту же версию (не старее).
 */
const pendingReads = new Map<string, Promise<Omit<Snapshot, 'version'>>>();
function sharedRead(q: Sql, bankId: string, version: string): Promise<Omit<Snapshot, 'version'>> {
  const key = `${bankId}:${version}`;
  let p = pendingReads.get(key);
  if (!p) {
    p = readState(q, bankId).finally(() => pendingReads.delete(key));
    pendingReads.set(key, p);
  }
  return p;
}

/**
 * Банк целиком: проводки, сделки, платежи, нарушения, предложения. Внутри транзакции вызывать с lock: true.
 * С блокировкой сначала ждём строку банка, потом остальное. Строка банка читается раньше остальных таблиц, поэтому
 * состояние, положенное в память под её номером, не старее этого номера (в худшем случае — лишнее перечитывание).
 * `fresh: true` — всё читается прямо из базы, без памяти сервера (для проверки баланса и итогов раунда).
 */
export async function loadBank(q: Sql, bankId: string, opts: { lock?: boolean; fresh?: boolean } = {}): Promise<BankState> {
  const fresh = opts.fresh === true;
  // блокировка — строго первой: всё остальное должно читаться уже после неё (иначе параллельные операции увидят старую кассу)
  const locked = opts.lock
    ? ((await q`select ${q(BANK_COLUMNS)} from banker.banks where id = ${bankId} for update`) as unknown as Row[])
    : null;
  const [rows, journal] = await Promise.all([
    locked ?? (q`select ${q(BANK_COLUMNS)} from banker.banks where id = ${bankId}` as unknown as Promise<Row[]>),
    journalOf(q, bankId, fresh),
  ]);
  const b = rows[0];
  if (!b) throw new Error('Банк не найден');

  const version = String(b.version ?? '0');
  const known = fresh || version === '0' ? undefined : snapshots.get(bankId);
  let state: Omit<Snapshot, 'version'>;
  if (known && known.version === version) {
    rememberSnapshot(bankId, known);
    state = copyOf(known);
  } else {
    const loaded = opts.lock || fresh || version === '0' ? await readState(q, bankId) : await sharedRead(q, bankId, version);
    if (!fresh && version !== '0') {
      const snap = { version, ...loaded };
      rememberSnapshot(bankId, snap);
      state = copyOf(snap); // в память — разобранное, наружу — копия
    } else {
      state = loaded;
    }
  }

  const bank: BankState = {
    id: b.id, gameId: b.game_id, name: b.name, status: b.status, revokedDay: b.revoked_day,
    emergencyStreak: b.emergency_streak, lowCarStreak: b.low_car_streak, lowCapitalStreak: b.low_capital_streak ?? 0, lastClosedDay: b.last_closed_day,
    capitalInjected: dec(b.capital_injected), entries: journal.entries.slice(), ...state, pending: emptyPending(),
  };
  primeBalances(bank, journal.entries.length, journal.sums);
  return bank;
}

const money = (d: Decimal) => d.toFixed(2);

/** Делит строки на части: в одном запросе Postgres принимает не больше 65 535 параметров. */
function chunks<T>(rows: T[], size = 1000): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

/**
 * Записывает накопленные изменения банка (bank.pending) и обнуляет их.
 * Изменённые сделки и платежи пишутся одним запросом на таблицу (а не по запросу на строку), а все запросы
 * отправляются разом: в транзакции они выполняются по порядку, как и раньше (сначала новые сделки, потом их правки,
 * платежи, проводки и т. д.), но без ожидания ответа на каждый. Если вызвать вне транзакции (общий пул соединений),
 * запись сама идёт в своей транзакции — по одному соединению, по порядку и целиком (или не записывается ничего).
 */
export async function saveBank(tx: Sql, bank: BankState): Promise<void> {
  const handle = tx as unknown as { savepoint?: unknown; begin?: unknown };
  if (typeof handle.savepoint !== 'function' && typeof handle.begin === 'function') {
    await tx.begin((t) => saveBank(t as unknown as Sql, bank));
    return;
  }
  const p = drainPending(bank);
  const dealRow = (d: Deal) => ({
    id: d.id, bank_id: bank.id, kind: d.kind, side: d.side, counterparty_id: d.counterpartyId, principal: money(d.principal),
    fx_usd: d.fxUsd ? money(d.fxUsd) : null, rate: d.rate.toFixed(8), start_day: d.startDay, maturity_day: d.maturityDay,
    interest_mode: d.interestMode, accrued: money(d.accrued), paid: money(d.paid), accrual_through: d.accrualThrough,
    status: d.status, carrying: money(d.carrying), meta: tx.json(JSON.parse(JSON.stringify(d.meta))),
  });
  const q: PromiseLike<unknown>[] = [];

  // новый номер состояния — при каждой записи: память серверов узнает, что состояние банка изменилось
  q.push(p.bankTouched
    ? tx`update banker.banks set status = ${bank.status}, revoked_day = ${bank.revokedDay}, emergency_streak = ${bank.emergencyStreak},
      low_car_streak = ${bank.lowCarStreak}, low_capital_streak = ${bank.lowCapitalStreak}, last_closed_day = ${bank.lastClosedDay}, capital_injected = ${money(bank.capitalInjected)},
      version = nextval('banker.bank_version_seq') where id = ${bank.id}`
    : tx`update banker.banks set version = nextval('banker.bank_version_seq') where id = ${bank.id}`);
  for (const part of chunks(p.dealsNew)) {
    q.push(tx`insert into banker.deals ${tx(part.map(dealRow), 'id', 'bank_id', 'kind', 'side', 'counterparty_id', 'principal', 'fx_usd', 'rate',
      'start_day', 'maturity_day', 'interest_mode', 'accrued', 'paid', 'accrual_through', 'status', 'carrying', 'meta')}`);
  }
  const dealById = new Map(bank.deals.map((d) => [d.id, d]));
  const touchedDeals = [...p.dealsTouched].map((id) => dealById.get(id)).filter((d): d is Deal => d !== undefined);
  for (const part of chunks(touchedDeals)) {
    const rows = part.map((d) => [
      d.id, money(d.principal), d.fxUsd ? money(d.fxUsd) : null, d.rate.toFixed(8), d.maturityDay, d.interestMode, money(d.accrued), money(d.paid),
      d.accrualThrough, d.status, money(d.carrying), JSON.stringify(d.meta),
    ]);
    q.push(tx`update banker.deals as d set principal = v.principal::numeric, fx_usd = v.fx_usd::numeric, rate = v.rate::numeric,
      maturity_day = v.maturity_day::int, interest_mode = v.interest_mode::text, accrued = v.accrued::numeric, paid = v.paid::numeric,
      accrual_through = v.accrual_through::int, status = v.status::text, carrying = v.carrying::numeric, meta = v.meta::jsonb
      from (values ${tx(rows as never)}) as v (id, principal, fx_usd, rate, maturity_day, interest_mode, accrued, paid, accrual_through, status, carrying, meta)
      where d.id = v.id::uuid`);
  }
  for (const part of chunks(p.flowsNew)) {
    q.push(tx`insert into banker.cash_flows ${tx(part.map((f) => ({
      id: f.id, bank_id: bank.id, deal_id: f.dealId, due_day: f.dueDay, kind: f.kind, direction: f.direction,
      amount: money(f.amount), status: f.status, memo: f.memo, paid_day: f.paidDay,
    })), 'id', 'bank_id', 'deal_id', 'due_day', 'kind', 'direction', 'amount', 'status', 'memo', 'paid_day')}`);
  }
  const flowById = new Map(bank.flows.map((f) => [f.id, f]));
  const touchedFlows = [...p.flowsTouched].map((id) => flowById.get(id)).filter((f): f is CashFlow => f !== undefined);
  for (const part of chunks(touchedFlows)) {
    const rows = part.map((f) => [f.id, money(f.amount), f.status, f.paidDay, f.dueDay]);
    q.push(tx`update banker.cash_flows as f set amount = v.amount::numeric, status = v.status::text, paid_day = v.paid_day::int, due_day = v.due_day::int
      from (values ${tx(rows as never)}) as v (id, amount, status, paid_day, due_day)
      where f.id = v.id::uuid`);
  }
  if (p.entries.length) {
    for (const part of chunks(p.entries)) {
      q.push(tx`insert into banker.entries ${tx(part.map((e) => ({
        id: e.id, bank_id: bank.id, day: e.day, kind: e.kind, memo: e.memo, deal_id: e.dealId,
      })), 'id', 'bank_id', 'day', 'kind', 'memo', 'deal_id')}`);
    }
    for (const part of chunks(p.entries.flatMap((e) => e.lines.map((l, i) => ({ entry_id: e.id, line_no: i + 1, account: l.account, amount: money(l.amount) }))))) {
      q.push(tx`insert into banker.entry_lines ${tx(part, 'entry_id', 'line_no', 'account', 'amount')}`);
    }
  }
  for (const part of chunks(p.violationsNew)) {
    q.push(tx`insert into banker.violations ${tx(part.map((v) => ({
      id: v.id, bank_id: bank.id, day: v.day, norm: v.norm, value: v.value ? v.value.toFixed(8) : null,
      limit_value: v.limit.toFixed(8), shortfall: money(v.shortfall), fine: money(v.fine), reason: v.reason,
    })), 'id', 'bank_id', 'day', 'norm', 'value', 'limit_value', 'shortfall', 'fine', 'reason')}`);
  }
  const offerById = new Map(bank.offers.map((o) => [o.id, o]));
  const touchedOffers = [...p.offersTouched].map((id) => offerById.get(id)).filter((o): o is Offer => o !== undefined);
  for (const part of chunks(touchedOffers)) {
    q.push(tx`insert into banker.offers ${tx(part.map((o) => ({
      id: o.id, bank_id: bank.id, kind: o.kind, amount: money(o.amount), term_days: o.termDays, rate: o.rate.toFixed(8), expires_day: o.expiresDay, status: o.status,
    })), 'id', 'bank_id', 'kind', 'amount', 'term_days', 'rate', 'expires_day', 'status')}
      on conflict (id) do update set status = excluded.status`);
  }
  for (const part of chunks(p.newsNew)) {
    q.push(tx`insert into banker.news ${tx(part.map((n) => ({
      game_id: n.gameId, bank_id: n.bankId, day: n.day, kind: n.kind, text: n.text,
    })), 'game_id', 'bank_id', 'day', 'kind', 'text')}`);
  }
  await Promise.all(q);
}
