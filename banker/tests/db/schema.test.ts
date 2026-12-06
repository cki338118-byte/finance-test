import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeDb, freshDb, TEST_DATABASE_URL, type Sql } from './setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

maybe('схема banker', () => {
  let sql: Sql;
  beforeAll(async () => { sql = await freshDb(); });
  afterAll(async () => { await closeDb(sql); });

  const newGame = async () => (await sql`insert into banker.games (name) values ('тест') returning id`)[0].id as string;
  const newBank = async (gameId: string, name = 'Банк') =>
    (await sql`insert into banker.banks (game_id, name, password_hash) values (${gameId}, ${name}, 'x') returning id`)[0].id as string;

  test('схему можно применять повторно без ошибок (идемпотентна)', async () => {
    await sql.unsafe(readFileSync(join(__dirname, '..', '..', 'db', 'schema.sql'), 'utf8'));
    await sql.unsafe(readFileSync(join(__dirname, '..', '..', 'db', 'schema.sql'), 'utf8'));
    const [{ n }] = await sql`select count(*)::int as n from information_schema.tables where table_schema = 'banker'`;
    expect(n).toBeGreaterThanOrEqual(14);
  });

  test('проводка с суммой строк ≠ 0 отклоняется при фиксации транзакции', async () => {
    const bankId = await newBank(await newGame(), 'А');
    await expect(sql.begin(async (tx) => {
      const [e] = await tx`insert into banker.entries (bank_id, day, kind, memo) values (${bankId}, 1, 'x', '') returning id`;
      await tx`insert into banker.entry_lines (entry_id, line_no, account, amount) values (${e.id}, 1, 'CASH', 10.00)`;
    })).rejects.toMatchObject({ code: '23514' });
    const [{ n }] = await sql`select count(*)::int as n from banker.entries where bank_id = ${bankId}`;
    expect(n).toBe(0);
  });

  test('сбалансированная проводка проходит', async () => {
    const bankId = await newBank(await newGame(), 'Б');
    await sql.begin(async (tx) => {
      const [e] = await tx`insert into banker.entries (bank_id, day, kind, memo) values (${bankId}, 1, 'raise', '') returning id`;
      await tx`insert into banker.entry_lines (entry_id, line_no, account, amount) values (${e.id}, 1, 'CASH', 100.00), (${e.id}, 2, 'DEPOSITS_CORP', -100.00)`;
    });
    const [{ s }] = await sql`select sum(amount)::text as s from banker.entry_lines l join banker.entries e on e.id = l.entry_id where e.bank_id = ${bankId}`;
    expect(Number(s)).toBe(0);
  });

  test('повторный ключ операции банка отклоняется (защита от двойного проведения)', async () => {
    const bankId = await newBank(await newGame(), 'В');
    await sql`insert into banker.operations (bank_id, idempotency_key, type, input, result, day) values (${bankId}, 'k1', 'raise', '{}', '{}', 1)`;
    await expect(sql`insert into banker.operations (bank_id, idempotency_key, type, input, result, day) values (${bankId}, 'k1', 'raise', '{}', '{}', 1)`)
      .rejects.toMatchObject({ code: '23505' });
    const other = await newBank(await newGame(), 'Г');
    await sql`insert into banker.operations (bank_id, idempotency_key, type, input, result, day) values (${other}, 'k1', 'raise', '{}', '{}', 1)`;
  });

  test('день игры закрывается только один раз', async () => {
    const gameId = await newGame();
    await sql`insert into banker.day_closings (game_id, day) values (${gameId}, 1)`;
    await expect(sql`insert into banker.day_closings (game_id, day) values (${gameId}, 1)`).rejects.toMatchObject({ code: '23505' });
  });

  test('названия банков внутри игры уникальны', async () => {
    const gameId = await newGame();
    await newBank(gameId, 'Альфа');
    await expect(newBank(gameId, 'Альфа')).rejects.toMatchObject({ code: '23505' });
  });

  test('на всех таблицах схемы включена защита RLS', async () => {
    const rows = await sql`
      select c.relname, c.relrowsecurity
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'banker' and c.relkind = 'r'`;
    expect(rows.length).toBeGreaterThanOrEqual(14);
    expect(rows.filter((r) => !r.relrowsecurity).map((r) => r.relname)).toEqual([]);
  });

  test('роль без привилегий владельца не видит строк, даже если ей выданы права на чтение (нет политик)', async () => {
    await sql.unsafe(`do $$ begin if not exists (select 1 from pg_roles where rolname = 'banker_probe') then create role banker_probe nologin; end if; end $$`);
    await sql.unsafe('grant usage on schema banker to banker_probe; grant select on all tables in schema banker to banker_probe');
    await newGame();
    const [{ owner }] = await sql`select count(*)::int as owner from banker.games`;
    expect(owner).toBeGreaterThan(0);
    const probe = await sql.begin(async (tx) => {
      await tx.unsafe('set local role banker_probe');
      const [{ n }] = await tx`select count(*)::int as n from banker.games`;
      return n;
    });
    expect(probe).toBe(0);
  });

  test('деньги хранятся с точностью до тийина', async () => {
    const gameId = await newGame();
    const bankId = await newBank(gameId, 'Д');
    await sql`insert into banker.deals (id, bank_id, kind, side, principal, rate, start_day, interest_mode, accrued, paid, accrual_through, status, carrying)
              values (gen_random_uuid(), ${bankId}, 'deposit_corp', 'liability', 2958904109.59, 0.18, 1, 'interest_day', 0, 0, 0, 'active', 2958904109.59)`;
    const [{ p }] = await sql`select principal::text as p from banker.deals where bank_id = ${bankId}`;
    expect(p).toBe('2958904109.59');
  });
});
