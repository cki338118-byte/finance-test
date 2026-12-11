import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { addBank, closeDay, createGame, startGame, verifyRoundBalance } from '../../src/server/service';
import { closeDb, freshDb, TEST_DATABASE_URL, type Sql } from './setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

maybe('случайные дефолты при закрытии дня (база)', () => {
  let sql: Sql;
  beforeAll(async () => { sql = await freshDb(); }, 120_000);
  afterAll(async () => { await closeDb(sql); });

  async function game(randomDefaults: boolean) {
    // вероятность 30 за месяц = каждый день: рейтинг D падает в первый же закрытый день
    const { gameId } = await createGame(sql, { name: 'Игра', seed: 5, config: { pdPerMonth: { D: '30' } } });
    await sql`update banker.games set options = ${sql.json({ randomDefaults })} where id = ${gameId}`;
    const ids: string[] = [];
    for (const name of ['Альфа', 'Бета']) ids.push((await addBank(sql, gameId, { name, passwordHash: 'x' })).bankId);
    await startGame(sql, gameId);
    return { gameId, ids };
  }
  const defaults = (gameId: string) => sql`select day, params from banker.events where game_id = ${gameId} and type = 'borrower_default' order by created_at, id`;

  test('параметр включён: каждый заёмщик D падает ровно один раз, в событиях пометка «автоматически», кредиты банков списаны, баланс сходится', async () => {
    const { gameId, ids } = await game(true);
    const dBorrowers = (await sql`select id from banker.borrowers where game_id = ${gameId} and rating = 'D' order by id`).map((r) => r.id as string);
    expect(dBorrowers.length).toBeGreaterThan(0);
    await closeDay(sql, gameId);
    const first = await defaults(gameId);
    expect(first.map((r) => (r.params as { borrowerId: string }).borrowerId).sort()).toEqual(dBorrowers);
    for (const r of first) {
      expect(r.day).toBe(1);
      expect((r.params as { auto?: boolean }).auto).toBe(true);
    }
    const defaulted = await sql`select d.counterparty_id from banker.deals d where d.bank_id in ${sql(ids)} and d.kind = 'loan' and d.status = 'defaulted'`;
    expect(defaulted.length).toBeGreaterThan(0);
    for (const r of defaulted) expect(dBorrowers).toContain(r.counterparty_id);
    const limits = await sql`select demand_limit::text from banker.borrowers where game_id = ${gameId} and rating = 'D'`;
    for (const r of limits) expect(Number(r.demand_limit)).toBe(0);
    const news = await sql`select count(*)::int as n from banker.news where game_id = ${gameId} and kind = 'borrower_default'`;
    expect(news[0].n).toBeGreaterThan(0);

    await closeDay(sql, gameId);
    expect((await defaults(gameId)).length).toBe(dBorrowers.length); // повторов нет
    expect((await verifyRoundBalance(sql, gameId)).ok).toBe(true);
  });

  test('параметр выключен: событий нет, кредиты на месте', async () => {
    const { gameId, ids } = await game(false);
    await closeDay(sql, gameId);
    await closeDay(sql, gameId);
    expect((await defaults(gameId)).length).toBe(0);
    const bad = await sql`select count(*)::int as n from banker.deals where bank_id in ${sql(ids)} and kind = 'loan' and status = 'defaulted'`;
    expect(bad[0].n).toBe(0);
  });

  test('событие преподавателя и автоматический дефолт не мешают друг другу: заёмщик, уже упавший вручную, автоматически не падает', async () => {
    const { gameId } = await game(true);
    const { triggerEvent } = await import('../../src/server/service');
    const [first] = (await sql`select id from banker.borrowers where game_id = ${gameId} and rating = 'D' order by id`).map((r) => r.id as string);
    await triggerEvent(sql, gameId, { type: 'borrower_default', borrowerId: first });
    await closeDay(sql, gameId);
    const ids = (await defaults(gameId)).map((r) => (r.params as { borrowerId: string }).borrowerId);
    expect(ids.filter((id) => id === first)).toHaveLength(1);
    expect(ids.length).toBe(3);
  });
});
