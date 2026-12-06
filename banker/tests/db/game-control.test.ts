import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { BN } from '../../src/engine/money';
import {
  GameStateError, RoundBalanceError, StaleDay, addBank, advanceToDay, closeDay, closeRound, commitOp, createGame, setPaused, startGame,
  verifyRoundBalance,
} from '../../src/server/service';
import { closeDb, freshDb, TEST_DATABASE_URL, type Sql } from './setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

maybe('управление игрой', () => {
  let sql: Sql;
  beforeAll(async () => { sql = await freshDb(); });
  afterAll(async () => { await closeDb(sql); });

  async function makeGame(names = ['Альфа', 'Бета'], opts: { totalDays?: number } = {}) {
    const { gameId } = await createGame(sql, { name: 'Игра', seed: 3, totalDays: opts.totalDays });
    const bankIds: string[] = [];
    for (const name of names) bankIds.push((await addBank(sql, gameId, { name, passwordHash: 'x' })).bankId);
    return { gameId, bankIds };
  }
  const game = async (id: string) => (await sql`select status, current_day from banker.games where id = ${id}`)[0] as { status: string; current_day: number };
  const raise = () => ({ type: 'raise' as const, instrument: 'deposit_corp' as const, amount: BN(10), termDays: 30 });

  test('старт: только из черновика и хотя бы с одним банком', async () => {
    const empty = await createGame(sql, { name: 'Пустая' });
    await expect(startGame(sql, empty.gameId)).rejects.toBeInstanceOf(GameStateError);
    const { gameId } = await makeGame();
    await startGame(sql, gameId);
    expect(await game(gameId)).toMatchObject({ status: 'running', current_day: 1 });
    await expect(startGame(sql, gameId)).rejects.toBeInstanceOf(GameStateError);
    await expect(addBank(sql, gameId, { name: 'Поздний', passwordHash: 'x' })).rejects.toThrow();
  });

  test('весь месяц: 30 закрытий дня, баланс сходится на каждом шаге, потом закрытие раунда и рейтинг', async () => {
    const { gameId, bankIds } = await makeGame();
    await startGame(sql, gameId);
    for (let day = 1; day <= 30; day++) {
      const r = await closeDay(sql, gameId, day);
      expect(r.closedDay).toBe(day);
      expect((await verifyRoundBalance(sql, gameId)).ok).toBe(true);
    }
    expect(await game(gameId)).toMatchObject({ status: 'paused', current_day: 31 });
    await expect(closeDay(sql, gameId)).rejects.toBeInstanceOf(GameStateError); // все дни закрыты — осталось закрыть раунд
    const { ranking } = await closeRound(sql, gameId);
    expect(await game(gameId)).toMatchObject({ status: 'finished' });
    expect(ranking.map((r) => r.bankId).sort()).toEqual([...bankIds].sort());
    expect(ranking[0].netProfit.gte(ranking[1].netProfit)).toBe(true);
    expect(ranking.every((r) => r.rank !== null)).toBe(true);
    const [{ n }] = await sql`select count(*)::int as n from banker.day_snapshots where bank_id = ${bankIds[0]}`;
    expect(n).toBe(30);
  }, 120_000);

  test('Review 5: два одновременных закрытия дня 1 — проведено одно, второе получает StaleDay, платежи не задвоены', async () => {
    const a = await makeGame(['Альфа', 'Бета']);
    const b = await makeGame(['Альфа', 'Бета']);
    await startGame(sql, a.gameId);
    await startGame(sql, b.gameId);
    await closeDay(sql, a.gameId, 1); // эталон: одно закрытие
    const results = await Promise.allSettled([closeDay(sql, b.gameId, 1), closeDay(sql, b.gameId, 1)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(failed.reason).toBeInstanceOf(StaleDay);
    const [{ n }] = await sql`select count(*)::int as n from banker.day_closings where game_id = ${b.gameId}`;
    expect(n).toBe(1);
    expect((await game(b.gameId)).current_day).toBe(2);
    const summary = async (gameId: string) => sql`
      select bk.name, count(*) filter (where f.status = 'paid')::int as paid, sum(l.amount) filter (where l.account = 'CASH')::text as cash
      from banker.banks bk
      left join banker.cash_flows f on f.bank_id = bk.id
      left join banker.entries e on e.bank_id = bk.id
      left join banker.entry_lines l on l.entry_id = e.id
      where bk.game_id = ${gameId} group by bk.name order by bk.name`;
    expect(await summary(b.gameId)).toEqual(await summary(a.gameId));
  }, 60_000);

  test('«Перейти к дню N»: закрывает дни по очереди до N − 1; повтор ничего не делает; дальше конца игры не уходит', async () => {
    const { gameId } = await makeGame();
    await startGame(sql, gameId);
    const r = await advanceToDay(sql, gameId, 10);
    expect(r.closedDays).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect((await game(gameId)).current_day).toBe(10);
    expect((await advanceToDay(sql, gameId, 10)).closedDays).toEqual([]);
    const far = await advanceToDay(sql, gameId, 99);
    expect(far.closedDays[far.closedDays.length - 1]).toBe(30);
    expect(await game(gameId)).toMatchObject({ status: 'paused', current_day: 31 });
  }, 120_000);

  test('пауза: операции отклоняются, день закрыть можно; возобновление возвращает операции', async () => {
    const { gameId, bankIds } = await makeGame();
    await startGame(sql, gameId);
    await setPaused(sql, gameId, true);
    expect(await commitOp(sql, { bankId: bankIds[0], idempotencyKey: randomUUID(), input: raise() })).toMatchObject({ status: 'rejected', blockers: [{ code: 'game_not_running' }] });
    await closeDay(sql, gameId, 1);
    await setPaused(sql, gameId, false);
    expect((await commitOp(sql, { bankId: bankIds[0], idempotencyKey: randomUUID(), input: raise() })).status).toBe('applied');
  });

  test('закрытие дня ждёт идущие операции и наоборот: параллельные операции и закрытие дня не ломают баланс', async () => {
    const { gameId, bankIds } = await makeGame();
    await startGame(sql, gameId);
    const ops = Array.from({ length: 6 }, () => commitOp(sql, { bankId: bankIds[0], idempotencyKey: randomUUID(), input: raise() }));
    const close = closeDay(sql, gameId, 1);
    const settled = await Promise.allSettled([...ops, close]);
    expect(settled.filter((s) => s.status === 'rejected')).toHaveLength(0);
    expect((await verifyRoundBalance(sql, gameId)).ok).toBe(true);
  }, 60_000);

  test('испорченный баланс: раунд закрыть нельзя, игра не завершается', async () => {
    const { gameId } = await makeGame();
    await startGame(sql, gameId);
    await advanceToDay(sql, gameId, 31);
    expect((await verifyRoundBalance(sql, gameId)).ok).toBe(true);
    // портим подучёт в обход движка: текущий счёт не гасится никогда, поэтому он действует и на 31-й день
    await sql`update banker.deals set principal = principal + 1000 where id = (select id from banker.deals where kind = 'current_account' and status = 'active' and bank_id in (select id from banker.banks where game_id = ${gameId}) limit 1)`;
    const report = await verifyRoundBalance(sql, gameId);
    expect(report.ok).toBe(false);
    expect(report.banks.some((b) => b.subledgerDiffs.length > 0)).toBe(true);
    await expect(closeRound(sql, gameId)).rejects.toBeInstanceOf(RoundBalanceError);
    expect((await game(gameId)).status).toBe('paused');
  }, 120_000);

  test('рейтинг: по чистой прибыли, взнос акционеров не считается прибылью, банк без лицензии — вне зачёта', async () => {
    const { gameId, bankIds } = await makeGame(['Альфа', 'Бета', 'Гамма']);
    await startGame(sql, gameId);
    await commitOp(sql, { bankId: bankIds[0], idempotencyKey: randomUUID(), input: { type: 'capital', amount: BN(10) } });
    await sql`update banker.banks set status = 'revoked', revoked_day = 5 where id = ${bankIds[2]}`;
    await advanceToDay(sql, gameId, 31);
    const { ranking } = await closeRound(sql, gameId);
    const alpha = ranking.find((r) => r.bankId === bankIds[0])!;
    const beta = ranking.find((r) => r.bankId === bankIds[1])!;
    expect(alpha.netProfit.minus(beta.netProfit).abs().lt(BN(3))).toBe(true); // 10 млрд капитала в прибыль не попали
    const gamma = ranking[ranking.length - 1];
    expect(gamma.bankId).toBe(bankIds[2]);
    expect(gamma.rank).toBeNull();
    expect(gamma.status).toBe('revoked');
    expect(ranking.slice(0, 2).map((r) => r.rank)).toEqual([1, 2]);
  }, 120_000);

  test('нельзя закрыть день в черновике и в завершённой игре', async () => {
    const { gameId } = await makeGame();
    await expect(closeDay(sql, gameId)).rejects.toBeInstanceOf(GameStateError);
    await startGame(sql, gameId);
    await advanceToDay(sql, gameId, 31);
    await closeRound(sql, gameId);
    await expect(closeDay(sql, gameId)).rejects.toBeInstanceOf(GameStateError);
  }, 120_000);
});
