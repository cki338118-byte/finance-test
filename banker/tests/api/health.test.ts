import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import * as health from '../../src/app/api/health/route';

const GET = health.GET;
import { closeRuntime } from '../../src/server/runtime';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const SECRET = 'test-secret-test-secret-test-secret-1234';
const ADMIN = 'совсем-секретный-пароль-9876';

maybe('проверка работоспособности /api/health', () => {
  let sql: Sql;
  let url: string;
  const saved = { ...process.env };
  const call = async () => { const res = await GET(); return { status: res.status, body: await res.json(), text: JSON.stringify(await (await GET()).json()) }; };

  beforeAll(async () => { sql = await freshDb(); url = urlOf(sql); }, 120_000);
  afterAll(async () => { process.env = saved; await closeRuntime(); await closeDb(sql); });
  beforeEach(() => { process.env.DATABASE_URL = url; process.env.SESSION_SECRET = SECRET; process.env.ADMIN_PASSWORD = ADMIN; });

  test('всё настроено: 200 и все четыре признака «да»', async () => {
    const r = await call();
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, checks: { database: true, schema: true, sessionSecret: true, adminPassword: true } });
  });

  test.each([['не задан', undefined], ['короче 8 знаков', 'short'], ['пустой', '']])('пароль администратора %s: adminPassword = нет, ответ 503', async (_n, value) => {
    if (value === undefined) delete process.env.ADMIN_PASSWORD; else process.env.ADMIN_PASSWORD = value;
    const r = await call();
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ ok: false, checks: { database: true, schema: true, sessionSecret: true, adminPassword: false } });
  });

  test.each([['не задан', undefined], ['короче 24 знаков', 'too-short-secret']])('секрет сессии %s: sessionSecret = нет, ответ 503', async (_n, value) => {
    if (value === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = value;
    const r = await call();
    expect(r.status).toBe(503);
    expect(r.body.checks).toEqual({ database: true, schema: true, sessionSecret: false, adminPassword: true });
  });

  test('база недоступна: database и schema = нет, ответ 503 быстро, без текстов ошибок и адреса базы', async () => {
    process.env.DATABASE_URL = 'postgres://postgres:парольбазы@127.0.0.1:1/banker_nowhere';
    const t0 = Date.now();
    const r = await call();
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(r.status).toBe(503);
    expect(r.body.checks).toEqual({ database: false, schema: false, sessionSecret: true, adminPassword: true });
    for (const secret of ['парольбазы', '127.0.0.1', 'ECONNREFUSED', 'banker_nowhere', 'postgres://']) expect(r.text).not.toContain(secret);
  });

  test('DATABASE_URL не задан: database = нет', async () => {
    delete process.env.DATABASE_URL;
    const r = await call();
    expect(r.status).toBe(503);
    expect(r.body.checks).toMatchObject({ database: false, schema: false });
  });

  test('схема устарела (нет столбца номера сессии): database = да, schema = нет', async () => {
    const old = await freshDb();
    try {
      await old.unsafe('alter table banker.banks drop column session_epoch');
      process.env.DATABASE_URL = urlOf(old);
      const r = await call();
      expect(r.status).toBe(503);
      expect(r.body.checks).toMatchObject({ database: true, schema: false });
    } finally { await closeRuntime(); await closeDb(old); }
  });

  test('схема устарела (нет номера версии банка — кэш сервера): database = да, schema = нет', async () => {
    const old = await freshDb();
    try {
      await old.unsafe('alter table banker.banks drop column version');
      process.env.DATABASE_URL = urlOf(old);
      const r = await call();
      expect(r.status).toBe(503);
      expect(r.body.checks).toMatchObject({ database: true, schema: false });
    } finally { await closeRuntime(); await closeDb(old); }
  });

  test('схема устарела (нет признака бота в банках): database = да, schema = нет', async () => {
    const old = await freshDb();
    try {
      await old.unsafe('alter table banker.banks drop column is_bot');
      process.env.DATABASE_URL = urlOf(old);
      const r = await call();
      expect(r.status).toBe(503);
      expect(r.body.checks).toMatchObject({ database: true, schema: false });
    } finally { await closeRuntime(); await closeDb(old); }
  });

  test('пустая база без схемы: database = да, schema = нет', async () => {
    const empty = await freshDb();
    try {
      await empty.unsafe('drop schema banker cascade');
      process.env.DATABASE_URL = urlOf(empty);
      const r = await call();
      expect(r.body.checks).toMatchObject({ database: true, schema: false });
    } finally { await closeRuntime(); await closeDb(empty); }
  });

  test('в ответе нет значений переменных окружения ни при каком исходе', async () => {
    for (const mutate of [() => {}, () => { process.env.ADMIN_PASSWORD = 'x'; }, () => { process.env.DATABASE_URL = 'postgres://u:пароль-в-адресе@127.0.0.1:1/x'; }]) {
      mutate();
      const r = await call();
      for (const v of [ADMIN, SECRET, url, 'пароль-в-адресе']) expect(r.text).not.toContain(v);
    }
  });

  test('только чтение: POST не поддерживается (405), ответ не кэшируется', async () => {
    expect((health as Record<string, unknown>).POST).toBeUndefined(); // у маршрута нет обработчика записи: Next.js отвечает 405
    const res = await GET();
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
