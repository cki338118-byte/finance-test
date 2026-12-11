import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createGameWithTeams, setGameOptions } from '../../src/server/admin';
import { closeDay, startGame } from '../../src/server/service';
import { closeDb, freshDb, TEST_DATABASE_URL, type Sql } from './setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

maybe('минимальный капитал в игре с базой', () => {
  let sql: Sql;
  beforeAll(async () => { sql = await freshDb(); });
  afterAll(async () => { await closeDb(sql); });

  const state = async (bankId: string) => (await sql`select status, low_capital_streak, revoked_day from banker.banks where id = ${bankId}`)[0];

  test('по умолчанию у стартового банка капитала хватает: счётчик нулевой, лицензия на месте', async () => {
    const g = await createGameWithTeams(sql, { name: 'Норма', totalDays: 30, teams: ['А'] });
    await setGameOptions(sql, g.gameId, { autoInspection: false });
    await startGame(sql, g.gameId);
    await closeDay(sql, g.gameId, 1);
    await closeDay(sql, g.gameId, 2);
    expect(await state(g.teams[0].bankId)).toMatchObject({ status: 'active', low_capital_streak: 0 });
  });

  test('преподаватель поднял минимум выше капитала: счётчик сохраняется между днями, на втором дне лицензия отозвана', async () => {
    const g = await createGameWithTeams(sql, { name: 'Высокий минимум', totalDays: 30, teams: ['А', 'Б'] });
    await setGameOptions(sql, g.gameId, { autoInspection: false });
    await sql`update banker.games set config = ${sql.json({ license: { minCapital: '400000000000' } })} where id = ${g.gameId}`;
    await startGame(sql, g.gameId);
    await closeDay(sql, g.gameId, 1);
    for (const t of g.teams) expect(await state(t.bankId), t.name).toMatchObject({ status: 'active', low_capital_streak: 1 });
    await closeDay(sql, g.gameId, 2);
    for (const t of g.teams) expect(await state(t.bankId), t.name).toMatchObject({ status: 'revoked', low_capital_streak: 2, revoked_day: 2 });
    const [{ n }] = await sql`select count(*)::int as n from banker.news where game_id = ${g.gameId} and text ilike '%минимальн%'`;
    expect(n).toBeGreaterThan(0);
  });
});
