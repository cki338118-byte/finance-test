import { randomUUID } from 'node:crypto';
import type Decimal from 'decimal.js';
import { closeDayForGame } from '../engine/day';
import { applyEvent, type GameEvent } from '../engine/events';
import { pickRandomDefaults } from '../engine/randomDefaults';
import { balanceSheet } from '../engine/ledger';
import { acceptOrder, reliability, validateOrder, type MarketOrder } from '../engine/market';
import { D } from '../engine/money';
import { applyOperation, declineOffer, previewOperation, type OperationPreview } from '../engine/operations';
import { formatPercent, formatSum } from '../lib/format';
import { reconcile } from '../engine/reconcile';
import { createInitialBank, defaultBorrowers } from '../engine/seed';
import type { AccountCode, BankState, Blocker, GameConfig, GameContext, NewsItem, OperationInput } from '../engine/types';
import type { Sql } from './db';
import { loadBank, loadGame, saveBank } from './persistence';

const json = <T>(v: T): unknown => JSON.parse(JSON.stringify(v));

/** Создаёт игру (черновик) с каталогом заёмщиков. `config` — только изменения относительно настроек по умолчанию. */
export async function createGame(
  sql: Sql,
  p: { name: string; totalDays?: number; config?: Partial<GameConfig> | Record<string, unknown>; seed?: number },
): Promise<{ gameId: string }> {
  const gameId = randomUUID();
  await sql.begin(async (tx) => {
    await tx`insert into banker.games (id, name, total_days, seed, config)
      values (${gameId}, ${p.name}, ${p.totalDays ?? 30}, ${p.seed ?? 1}, ${tx.json(json(p.config ?? {}) as never)})`;
    const rows = defaultBorrowers().map((b) => ({
      game_id: gameId, id: b.id, name: b.name, sector: b.sector, rating: b.rating, demand_limit: b.demandLimit.toFixed(2),
      collaterals: tx.json(b.collaterals), loan_types: tx.json(b.loanTypes), max_rate_base: b.maxRateBase.toFixed(8),
    }));
    await tx`insert into banker.borrowers ${tx(rows, 'game_id', 'id', 'name', 'sector', 'rating', 'demand_limit', 'collaterals', 'loan_types', 'max_rate_base')}`;
  });
  return { gameId };
}

/** Добавляет банк-команду со стартовым балансом (только пока игра в черновике). */
export async function addBank(sql: Sql, gameId: string, p: { name: string; passwordHash: string; botStyle?: string }): Promise<{ bankId: string }> {
  const bankId = randomUUID();
  await sql.begin(async (tx) => {
    const ctx = await loadGame(tx as unknown as Sql, gameId, { lock: 'update' });
    if (ctx.status !== 'draft') throw new Error('Банки можно добавлять только до начала игры');
    const [{ n }] = await tx`select count(*)::int as n from banker.banks where game_id = ${gameId}`;
    await tx`insert into banker.banks (id, game_id, name, password_hash, variant, is_bot, bot_style)
      values (${bankId}, ${gameId}, ${p.name}, ${p.passwordHash}, ${n % 5}, ${p.botStyle !== undefined}, ${p.botStyle ?? null})`;
    const bank = createInitialBank(ctx, { id: bankId, name: p.name, variant: n % 5 });
    await saveBank(tx as unknown as Sql, bank);
  });
  return { bankId };
}

/** Предпросмотр операции без записи в базу. */
export async function previewOp(sql: Sql, bankId: string, input: OperationInput): Promise<OperationPreview> {
  const bank = await loadBank(sql, bankId);
  const ctx = await loadGame(sql, bank.gameId);
  return previewOperation(bank, ctx, input);
}

export type CommitResult =
  | { status: 'applied'; preview: OperationPreview }
  | { status: 'replayed'; preview: unknown }
  | { status: 'rejected'; blockers: Blocker[] };

/**
 * Подтверждение операции одной транзакцией: блокировка игры (общая) и банка, проверка повтора по ключу,
 * проведение движком, запись изменений. Повтор с тем же ключом возвращает прежний результат.
 * Отклонённая операция ничего не пишет и ключ не занимает.
 */
export async function commitOp(
  sql: Sql,
  a: { bankId: string; idempotencyKey: string; input: OperationInput; expectedHash?: string },
): Promise<CommitResult> {
  const [owner] = await sql`select game_id from banker.banks where id = ${a.bankId}`;
  if (!owner) throw new Error('Банк не найден');
  const gameId = owner.game_id as string;

  const attempt = async (): Promise<CommitResult> => sql.begin(async (rawTx) => {
    const tx = rawTx as unknown as Sql;
    await loadGame(tx, gameId, { lock: 'share' });           // день закрывается только когда нет проводящихся операций
    const bank = await loadBank(tx, a.bankId, { lock: true }); // дальше состояние банка читается уже под блокировкой
    const [prev] = await tx`select result from banker.operations where bank_id = ${a.bankId} and idempotency_key = ${a.idempotencyKey}`;
    if (prev) return { status: 'replayed', preview: prev.result } as CommitResult;
    const ctx = await loadGame(tx, gameId);
    const r = applyOperation(bank, ctx, a.input, { expectedHash: a.expectedHash });
    if (!r.ok) return { status: 'rejected', blockers: r.blockers } as CommitResult;
    await saveBank(tx, bank);
    await tx`insert into banker.operations (bank_id, idempotency_key, type, input, result, day)
      values (${a.bankId}, ${a.idempotencyKey}, ${a.input.type}, ${tx.json(json(a.input) as never)}, ${tx.json(json(r.preview) as never)}, ${ctx.day})`;
    return { status: 'applied', preview: r.preview } as CommitResult;
  }) as Promise<CommitResult>;

  try {
    return await attempt();
  } catch (e) {
    // на случай гонки двух запросов с одним ключом: уникальность в базе — последний рубеж защиты
    if ((e as { code?: string }).code === '23505') {
      const [prev] = await sql`select result from banker.operations where bank_id = ${a.bankId} and idempotency_key = ${a.idempotencyKey}`;
      if (prev) return { status: 'replayed', preview: prev.result };
    }
    throw e;
  }
}


// ---------------------------------------------------------------- управление игрой

/** Действие недопустимо в текущем состоянии игры (например, закрыть день в черновике). */
export class GameStateError extends Error {}
/** Объекта нет или он чужой (чужое от несуществующего не отличаем, чтобы не раскрывать чужие данные). */
export class NotFoundError extends GameStateError {}
/** Администратор прислал недопустимое значение (например, «перейти назад по времени»). */
export class InputError extends Error {}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** День уже закрыт (другим запросом) или не совпадает с ожидаемым. */
export class StaleDay extends Error {}
/** Баланс банка не сходится — раунд закрыть нельзя, пока ошибка не исправлена. */
export class RoundBalanceError extends Error {
  constructor(public report: BalanceReport) {
    const bad = report.banks.filter((b) => !b.diff.isZero() || b.subledgerDiffs.length > 0).map((b) => `«${b.name}»`);
    super(`Баланс банка не сходится: раунд закрыть нельзя. Проверьте банки: ${bad.join(', ')}.`);
  }
}

export interface BalanceReport {
  ok: boolean;
  banks: { bankId: string; name: string; diff: Decimal; subledgerDiffs: { account: AccountCode; ledger: Decimal; deals: Decimal }[] }[];
}

async function lockedGame(tx: Sql, gameId: string) {
  const [g] = await tx`select id, status, current_day, total_days from banker.games where id = ${gameId} for update`;
  if (!g) throw new GameStateError('Игра не найдена');
  return g as { id: string; status: string; current_day: number; total_days: number };
}

export async function startGame(sql: Sql, gameId: string): Promise<void> {
  await sql.begin(async (rawTx) => {
    const tx = rawTx as unknown as Sql;
    const g = await lockedGame(tx, gameId);
    if (g.status !== 'draft') throw new GameStateError('Игра уже начата');
    const [{ n }] = await tx`select count(*)::int as n from banker.banks where game_id = ${gameId}`;
    if (n < 1) throw new GameStateError('Добавьте хотя бы одну команду');
    await tx`update banker.games set status = 'running', current_day = 1 where id = ${gameId}`;
  });
}

/** Пауза для игроков: операции закрыты, администратор может закрывать дни. */
export async function setPaused(sql: Sql, gameId: string, paused: boolean): Promise<void> {
  await sql.begin(async (rawTx) => {
    const tx = rawTx as unknown as Sql;
    const g = await lockedGame(tx, gameId);
    if (paused) {
      if (g.status !== 'running') throw new GameStateError('Поставить на паузу можно только идущую игру');
      await tx`update banker.games set status = 'paused' where id = ${gameId}`;
    } else {
      if (g.status !== 'paused' || g.current_day > g.total_days) throw new GameStateError('Игра не на паузе');
      await tx`update banker.games set status = 'running' where id = ${gameId}`;
    }
  });
}

/**
 * Закрывает текущий игровой день для всех банков одной транзакцией: эксклюзивная блокировка игры,
 * уникальность (игра, день) и проверка ожидаемого дня гарантируют, что день проведётся ровно один раз.
 */
export async function closeDay(sql: Sql, gameId: string, expectedDay?: number): Promise<{ closedDay: number; results: unknown }> {
  return sql.begin(async (rawTx) => {
    const tx = rawTx as unknown as Sql;
    const g = await lockedGame(tx, gameId);
    if (g.status !== 'running' && g.status !== 'paused') throw new GameStateError('Игра не идёт');
    if (g.current_day > g.total_days) throw new GameStateError('Все дни закрыты — осталось закрыть раунд');
    if (expectedDay !== undefined && expectedDay !== g.current_day) throw new StaleDay(`Сейчас день ${g.current_day}, а не ${expectedDay}`);
    const day = g.current_day;
    try {
      await tx`insert into banker.day_closings (game_id, day) values (${gameId}, ${day})`;
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new StaleDay(`День ${day} уже закрыт`);
      throw e;
    }
    let ctx = await loadGame(tx, gameId);
    const ids = await tx`select id from banker.banks where game_id = ${gameId} order by id`;
    // все банки разом: запросы блокировок уходят по порядку id (как и раньше), остальное читается после своей блокировки
    const banks: BankState[] = await Promise.all(ids.map((r) => loadBank(tx, r.id as string, { lock: true })));
    if (ctx.options.randomDefaults) {
      // случайные дефолты заёмщиков (параметр игры): каждый заёмщик может упасть только один раз за игру
      const fallen = new Set((await tx`select params->>'borrowerId' as id from banker.events where game_id = ${gameId} and type = 'borrower_default'`).map((r) => r.id as string));
      for (const borrowerId of pickRandomDefaults(ctx, day, fallen)) {
        ({ ctx } = await applyEventAndSave(tx, gameId, ctx, banks, { type: 'borrower_default', borrowerId }, { auto: true }));
      }
    }
    const results = closeDayForGame(banks, ctx);
    for (const bank of banks) {
      const res = results[bank.id];
      const bs = balanceSheet(bank);
      await saveBank(tx, bank);
      await tx`insert into banker.day_snapshots (bank_id, day, data) values (${bank.id}, ${day},
        ${tx.json(json({ day, assets: bs.assets, profit: bs.profit, result: { ...res, snapshot: undefined }, snapshot: res.snapshot }) as never)})`;
    }
    await tx`update banker.market_orders set status = 'cancelled'
      where game_id = ${gameId} and status = 'open' and bank_id in (select id from banker.banks where game_id = ${gameId} and status = 'revoked')`;
    await tx`update banker.games set current_day = ${day + 1}, status = ${day >= g.total_days ? 'paused' : g.status} where id = ${gameId}`;
    return { closedDay: day, results: json(results) };
  }) as Promise<{ closedDay: number; results: unknown }>;
}

/** «Перейти к дню N»: закрывает дни по очереди (каждый — своей транзакцией), пока текущим днём не станет N. */
export async function advanceToDay(sql: Sql, gameId: string, targetDay: number): Promise<{ closedDays: number[] }> {
  const closed: number[] = [];
  for (;;) {
    const [g] = await sql`select status, current_day, total_days from banker.games where id = ${gameId}`;
    if (!g) throw new GameStateError('Игра не найдена');
    if (g.current_day >= targetDay || g.current_day > g.total_days) break;
    const r = await closeDay(sql, gameId, g.current_day as number);
    closed.push(r.closedDay);
  }
  return { closedDays: closed };
}

/** Проверка баланса каждого банка: «Активы = Обязательства + Капитал» и сверка сделок с проводками. */
export async function verifyRoundBalance(sql: Sql, gameId: string): Promise<BalanceReport> {
  const ids = await sql`select id from banker.banks where game_id = ${gameId} order by id`;
  // проверка читает базу, а не память сервера; банки — разом
  const loaded = await Promise.all(ids.map((r) => loadBank(sql, r.id as string, { fresh: true })));
  const banks: BalanceReport['banks'] = loaded.map((bank) => {
    const bs = balanceSheet(bank);
    const rec = reconcile(bank);
    return { bankId: bank.id, name: bank.name, diff: bs.diff, subledgerDiffs: rec.diffs };
  });
  return { ok: banks.every((b) => b.diff.isZero() && b.subledgerDiffs.length === 0), banks };
}

export interface RankingRow { bankId: string; name: string; netProfit: Decimal; status: string; rank: number | null }

/**
 * Закрытие раунда: все дни закрыты, баланс всех банков сходится (иначе RoundBalanceError и игра остаётся как есть).
 * Рейтинг — по чистой прибыли; взносы акционеров в прибыль не входят; банки без лицензии — вне зачёта.
 */
export async function closeRound(sql: Sql, gameId: string): Promise<{ ranking: RankingRow[] }> {
  return sql.begin(async (rawTx) => {
    const tx = rawTx as unknown as Sql;
    const g = await lockedGame(tx, gameId);
    if (g.status === 'finished') throw new GameStateError('Игра уже завершена');
    if (g.current_day <= g.total_days) throw new GameStateError('Не все дни закрыты');
    const report = await verifyRoundBalance(tx, gameId);
    if (!report.ok) throw new RoundBalanceError(report);
    const loaded = await Promise.all(report.banks.map((b) => loadBank(tx, b.bankId, { fresh: true }))); // итог раунда — прямо из базы
    const rows: RankingRow[] = loaded.map((bank) => ({ bankId: bank.id, name: bank.name, netProfit: balanceSheet(bank).profit, status: bank.status, rank: null }));
    const byProfit = (a: RankingRow, b: RankingRow) => b.netProfit.comparedTo(a.netProfit);
    const active = rows.filter((r) => r.status === 'active').sort(byProfit);
    active.forEach((r, i) => { r.rank = i + 1; });
    const out = [...active, ...rows.filter((r) => r.status !== 'active').sort(byProfit)];
    await tx`update banker.games set status = 'finished' where id = ${gameId}`;
    return { ranking: out };
  }) as Promise<{ ranking: RankingRow[] }>;
}


// ---------------------------------------------------------------- межбанковский рынок

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const orderFrom = (r: Row): MarketOrder => ({
  id: r.id, gameId: r.game_id, bankId: r.bank_id, side: r.side, amount: D(r.amount), remaining: D(r.remaining),
  rate: D(r.rate), termDays: r.term_days, status: r.status, createdDay: r.created_day,
});

async function gameOf(sql: Sql, bankId: string): Promise<string> {
  const [b] = await sql`select game_id from banker.banks where id = ${bankId}`;
  if (!b) throw new GameStateError('Банк не найден');
  return b.game_id as string;
}

/** Размещает заявку на межбанковском рынке. Денег под заявку не резервируется. Повтор с тем же ключом возвращает ту же заявку. */
export async function placeOrder(
  sql: Sql,
  a: { bankId: string; idempotencyKey: string; side: 'offer' | 'request'; amount: Decimal; rate: Decimal; termDays: number },
): Promise<{ orderId: string } | { blockers: Blocker[] }> {
  const gameId = await gameOf(sql, a.bankId);
  return sql.begin(async (rawTx) => {
    const tx = rawTx as unknown as Sql;
    await loadGame(tx, gameId, { lock: 'share' });
    const bank = await loadBank(tx, a.bankId, { lock: true });
    const [prev] = await tx`select result from banker.operations where bank_id = ${a.bankId} and idempotency_key = ${a.idempotencyKey}`;
    if (prev) return prev.result as { orderId: string };
    const ctx = await loadGame(tx, gameId);
    const blockers = validateOrder(bank, ctx, { side: a.side, amount: a.amount, rate: a.rate, termDays: a.termDays });
    if (blockers.length) return { blockers };
    const orderId = randomUUID();
    await tx`insert into banker.market_orders (id, game_id, bank_id, side, amount, remaining, rate, term_days, created_day)
      values (${orderId}, ${gameId}, ${a.bankId}, ${a.side}, ${a.amount.toFixed(2)}, ${a.amount.toFixed(2)}, ${a.rate.toFixed(8)}, ${a.termDays}, ${ctx.day})`;
    await tx`insert into banker.operations (bank_id, idempotency_key, type, input, result, day)
      values (${a.bankId}, ${a.idempotencyKey}, 'place_order', ${tx.json(json({ ...a, idempotencyKey: undefined }) as never)}, ${tx.json({ orderId })}, ${ctx.day})`;
    return { orderId };
  }) as Promise<{ orderId: string } | { blockers: Blocker[] }>;
}

/** Снимает свою открытую заявку. */
export async function cancelOrder(sql: Sql, a: { bankId: string; orderId: string }): Promise<void> {
  if (!UUID.test(a.orderId)) throw new NotFoundError('Заявка не найдена');
  await sql.begin(async (rawTx) => {
    const tx = rawTx as unknown as Sql;
    const [o] = await tx`select * from banker.market_orders where id = ${a.orderId} for update`;
    if (!o || o.bank_id !== a.bankId) throw new NotFoundError('Заявка не найдена');
    if (o.status === 'cancelled') return;
    if (o.status === 'filled') throw new GameStateError('Заявка уже исполнена');
    await tx`update banker.market_orders set status = 'cancelled' where id = ${a.orderId}`;
  });
}

/**
 * Принимает заявку (целиком или частично) одной транзакцией. Порядок блокировок: игра (общая) → заявка → оба банка
 * в порядке id, поэтому встречные сделки не блокируют друг друга. Повтор с тем же ключом — «replayed».
 */
export async function takeOrder(
  sql: Sql,
  a: { bankId: string; orderId: string; amount: Decimal; idempotencyKey: string },
): Promise<{ status: 'applied' | 'replayed' } | { blockers: Blocker[] }> {
  if (!UUID.test(a.orderId)) return { blockers: [{ code: 'order_not_found', message: 'Такой заявки нет.' }] };
  const gameId = await gameOf(sql, a.bankId);
  return sql.begin(async (rawTx) => {
    const tx = rawTx as unknown as Sql;
    await loadGame(tx, gameId, { lock: 'share' });
    const [o] = await tx`select * from banker.market_orders where id = ${a.orderId} and game_id = ${gameId} for update`;
    if (!o) return { blockers: [{ code: 'order_not_found', message: 'Такой заявки нет.' }] };
    const ids = [...new Set([a.bankId, o.bank_id as string])].sort();
    await tx`select id from banker.banks where id in ${tx(ids)} order by id for update`;
    const [prev] = await tx`select 1 from banker.operations where bank_id = ${a.bankId} and idempotency_key = ${a.idempotencyKey}`;
    if (prev) return { status: 'replayed' as const };
    const ctx = await loadGame(tx, gameId);
    const taker = await loadBank(tx, a.bankId);
    const owner = o.bank_id === a.bankId ? taker : await loadBank(tx, o.bank_id as string);
    const r = acceptOrder(orderFrom(o), taker, owner, ctx, a.amount);
    if (!r.ok) return { blockers: r.blockers };
    const text = (me: BankState, other: BankState, lending: boolean) =>
      `${lending ? 'Вы дали' : 'Вы получили'} ${formatSum(a.amount)} ${lending ? 'банку' : 'от банка'} «${other.name}» на ${r.order.termDays} дн. под ${formatPercent(r.order.rate)} годовых.`
      + (me === owner ? ` Банк «${other.name}» принял вашу заявку.` : '');
    const lender = o.side === 'offer' ? owner : taker;
    const news = (bank: BankState, other: BankState): NewsItem => ({
      gameId, bankId: bank.id, day: ctx.day, kind: 'interbank', text: text(bank, other, bank === lender),
    });
    taker.pending.newsNew.push(news(taker, owner));
    if (owner !== taker) owner.pending.newsNew.push(news(owner, taker));
    await saveBank(tx, taker);
    if (owner !== taker) await saveBank(tx, owner);
    await tx`update banker.market_orders set remaining = ${r.order.remaining.toFixed(2)}, status = ${r.order.status} where id = ${a.orderId}`;
    await tx`insert into banker.operations (bank_id, idempotency_key, type, input, result, day)
      values (${a.bankId}, ${a.idempotencyKey}, 'take_order', ${tx.json({ orderId: a.orderId, amount: a.amount.toFixed(2) })}, ${tx.json({ status: 'applied' })}, ${ctx.day})`;
    return { status: 'applied' as const };
  }) as Promise<{ status: 'applied' | 'replayed' } | { blockers: Blocker[] }>;
}

/**
 * Отклоняет предложение крупного вкладчика одной транзакцией (блокировка банка). Повтор безопасен:
 * уже отклонённое предложение отвечает так же, как первое нажатие.
 */
export async function declineOfferFor(sql: Sql, a: { bankId: string; offerId: string }): Promise<{ status: 'declined' } | { blockers: Blocker[] }> {
  const gameId = await gameOf(sql, a.bankId);
  return sql.begin(async (rawTx) => {
    const tx = rawTx as unknown as Sql;
    await loadGame(tx, gameId, { lock: 'share' });
    const bank = await loadBank(tx, a.bankId, { lock: true });
    if (bank.offers.find((o) => o.id === a.offerId)?.status === 'declined') return { status: 'declined' as const };
    const ctx = await loadGame(tx, gameId);
    const r = declineOffer(bank, ctx, a.offerId);
    if (!r.ok) return { blockers: r.blockers };
    await saveBank(tx, bank);
    return { status: 'declined' as const };
  }) as Promise<{ status: 'declined' } | { blockers: Blocker[] }>;
}

/** Открытые заявки игры с названием банка и индикатором его надёжности. */
export async function listOrders(sql: Sql, gameId: string): Promise<(MarketOrder & { bankName: string; reliability: 'green' | 'yellow' | 'red' })[]> {
  const rows: Row[] = await sql`
    select o.*, b.name as bank_name from banker.market_orders o join banker.banks b on b.id = o.bank_id
    where o.game_id = ${gameId} and o.status = 'open' order by o.created_at, o.id`;
  if (!rows.length) return [];
  const ctx = await loadGame(sql, gameId);
  const owners = [...new Set(rows.map((r) => r.bank_id as string))];
  const loaded = await Promise.all(owners.map((id) => loadBank(sql, id)));
  const marks = new Map<string, 'green' | 'yellow' | 'red'>(loaded.map((b) => [b.id, reliability(b, ctx)]));
  return rows.map((r) => ({ ...orderFrom(r), bankName: r.bank_name, reliability: marks.get(r.bank_id)! }));
}

// ---------------------------------------------------------------- события и новости

/**
 * Применяет событие к уже загруженным (и заблокированным) банкам и записывает всё в базе: банки, рынок, курс, заёмщиков,
 * запись о событии. Возвращает обновлённый контекст игры. `auto` — событие вызвано самой игрой (случайный дефолт).
 */
async function applyEventAndSave(
  tx: Sql, gameId: string, ctx: GameContext, banks: BankState[], ev: GameEvent, opts: { auto?: boolean } = {},
): Promise<{ news: NewsItem[]; ctx: GameContext }> {
  const { news, ctx: next } = applyEvent(banks, ctx, ev);
  for (const bank of banks) await saveBank(tx, bank);
  await tx`update banker.games set fx_rate = ${next.fxRate.toFixed(4)},
    market = ${tx.json({ baseShift: next.market.baseShift.toString(), crisis: next.market.crisis, depositCapacityFactor: next.market.depositCapacityFactor.toString() })}
    where id = ${gameId}`;
  for (const [i, b] of next.borrowers.entries()) {
    const old = ctx.borrowers[i];
    if (old.rating === b.rating && old.demandLimit.eq(b.demandLimit) && old.maxRateBase.eq(b.maxRateBase)) continue;
    await tx`update banker.borrowers set rating = ${b.rating}, demand_limit = ${b.demandLimit.toFixed(2)}, max_rate_base = ${b.maxRateBase.toFixed(8)}
      where game_id = ${gameId} and id = ${b.id}`;
  }
  await tx`insert into banker.events (game_id, day, type, params) values (${gameId}, ${ctx.day}, ${ev.type}, ${tx.json(json({ ...ev, ...(opts.auto ? { auto: true } : {}) }) as never)})`;
  return { news, ctx: next };
}

/** Применяет событие администратора ко всем банкам игры, сохраняет изменения рынка, курса и заёмщиков. */
export async function triggerEvent(sql: Sql, gameId: string, ev: GameEvent): Promise<{ newsCount: number }> {
  return sql.begin(async (rawTx) => {
    const tx = rawTx as unknown as Sql;
    const ctx = await loadGame(tx, gameId, { lock: 'update' });
    if (ctx.status !== 'running' && ctx.status !== 'paused') throw new GameStateError('События доступны только в идущей игре');
    const ids = await tx`select id from banker.banks where game_id = ${gameId} order by id`;
    // все банки разом: запросы блокировок уходят по порядку id (как и раньше), остальное читается после своей блокировки
    const banks: BankState[] = await Promise.all(ids.map((r) => loadBank(tx, r.id as string, { lock: true })));
    const { news } = await applyEventAndSave(tx, gameId, ctx, banks, ev);
    return { newsCount: news.length };
  }) as Promise<{ newsCount: number }>;
}

export type NewsRow = NewsItem & { id: number };

/** Новости банка и общие новости игры; `sinceId` — показать только более новые. */
export async function listNews(sql: Sql, bankId: string, sinceId = 0): Promise<NewsRow[]> {
  const gameId = await gameOf(sql, bankId);
  const rows: Row[] = await sql`
    select id::text as id, game_id, bank_id, day, kind, text from banker.news
    where game_id = ${gameId} and (bank_id = ${bankId} or bank_id is null) and id > ${sinceId}
    order by id`;
  return rows.map((r) => ({ id: Number(r.id), gameId: r.game_id, bankId: r.bank_id, day: r.day, kind: r.kind, text: r.text }));
}
