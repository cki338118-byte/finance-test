import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { initDatabase } from '../../scripts/db-init';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from './setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const run = promisify(execFile);
const TSX = join(__dirname, '..', '..', 'node_modules', '.bin', 'tsx');
const SCRIPT = join(__dirname, '..', '..', 'scripts', 'db-init.ts');
const cli = async (env: Record<string, string | undefined>) => {
  try {
    const { stdout, stderr } = await run(TSX, [SCRIPT], { env: { ...process.env, DATABASE_URL: undefined, ...env }, timeout: 60_000 });
    return { code: 0, out: stdout + stderr };
  } catch (e) {
    const err = e as { code?: number; stdout?: string; stderr?: string };
    return { code: err.code ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
};

maybe('npm run db:init — применение схемы к пустой базе', () => {
  let db: Sql;
  beforeAll(async () => { db = await freshDb(); await db.unsafe('drop schema banker cascade'); }, 120_000);
  afterAll(async () => { await closeDb(db); });

  test('на пустой базе создаёт схему; повторный запуск проходит без ошибок и не стирает данные', async () => {
    expect((await db`select count(*)::int as n from information_schema.schemata where schema_name = 'banker'`)[0].n).toBe(0);
    await initDatabase(urlOf(db));
    await db`insert into banker.games (name, total_days, seed) values ('Сохранить', 30, 1)`;
    await initDatabase(urlOf(db));
    await initDatabase(urlOf(db));
    expect((await db`select name from banker.games`).map((r) => r.name)).toEqual(['Сохранить']);
    for (const table of ['banks', 'deals', 'entries', 'login_attempts', 'settings_log']) expect((await db.unsafe(`select count(*)::int as n from banker.${table}`))[0].n, table).toBeGreaterThanOrEqual(0);
  });

  test('команда из консоли: успех — понятная строка, пароль и адрес базы не печатаются', async () => {
    const withPassword = urlOf(db).replace('postgres@', 'postgres:S3cretPassw0rd@');
    const r = await cli({ DATABASE_URL: withPassword });
    expect(r.code).toBe(0);
    expect(r.out).toContain('Схема базы данных применена');
    for (const leak of ['S3cretPassw0rd', '127.0.0.1', '54329', 'postgres://']) expect(r.out, leak).not.toContain(leak);
  });

  test('без DATABASE_URL и при недоступной базе — понятное сообщение по-русски, код 1, пароль не печатается', async () => {
    const none = await cli({});
    expect(none.code).toBe(1);
    expect(none.out).toMatch(/DATABASE_URL/);
    const down = await cli({ DATABASE_URL: 'postgres://postgres:S3cretPassw0rd@127.0.0.1:1/nowhere' });
    expect(down.code).toBe(1);
    expect(down.out).toMatch(/Не удалось применить схему/);
    for (const leak of ['S3cretPassw0rd', 'nowhere', 'postgres://']) expect(down.out, leak).not.toContain(leak);
  });
});
