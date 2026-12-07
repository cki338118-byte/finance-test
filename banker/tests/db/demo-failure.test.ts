import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createDemoGame } from '../../src/server/demo';
import { closeDb, freshDb, TEST_DATABASE_URL, type Sql } from './setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

maybe('демо-игра: сбой посреди сценария', () => {
  let sql: Sql;
  beforeAll(async () => { sql = await freshDb(); }, 120_000);
  afterAll(async () => { await closeDb(sql); });

  test('ошибка базы на первой же заявке рынка: недостроенная игра удаляется целиком, в базе нет следов', async () => {
    await sql.unsafe(`create function banker.zz_fail() returns trigger language plpgsql as $$ begin raise exception 'тестовый сбой'; end $$;
      create trigger zz_fail before insert on banker.market_orders for each row execute function banker.zz_fail();`);
    await expect(createDemoGame(sql)).rejects.toThrow(/тестовый сбой/);
    await sql.unsafe('drop trigger zz_fail on banker.market_orders; drop function banker.zz_fail();');
    for (const table of ['games', 'banks', 'deals', 'entries', 'borrowers', 'events', 'news', 'operations']) {
      expect((await sql.unsafe(`select count(*)::int as n from banker.${table}`))[0].n, table).toBe(0);
    }
    // после сбоя демо снова создаётся без помех
    expect((await createDemoGame(sql)).skipped).toEqual([]);
  });
});
