import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { hashPassword } from '../../src/server/auth';
import { closeRuntime } from '../../src/server/runtime';
import { throttleKey } from '../../src/server/throttle';
import { addBank, createGame } from '../../src/server/service';
import { POST as login } from '../../src/app/api/login/route';
import { POST as adminLogin } from '../../src/app/api/admin/login/route';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const post = (path: string, body: unknown, ip?: string) => new Request(`http://localhost${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...(ip ? { 'x-forwarded-for': ip } : {}) }, body: JSON.stringify(body),
});
const team = (name: string, password: string, ip?: string) => login(post('/api/login', { team: name, password }, ip));
const admin = (password: string, ip?: string) => adminLogin(post('/api/admin/login', { password }, ip));

describe('ключ ограничения', () => {
  const req = (h: Record<string, string> = {}) => new Request('http://localhost/x', { headers: h });
  test('название команды без учёта регистра и пробелов; первый адрес из x-forwarded-for; без адреса — «local»', () => {
    expect(throttleKey('team', ' Альфа ', req({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }))).toBe(throttleKey('team', 'альфа', req({ 'x-forwarded-for': '1.2.3.4' })));
    expect(throttleKey('team', 'Альфа', req())).toContain('local');
    expect(throttleKey('team', 'Альфа', req({ 'x-forwarded-for': '1.1.1.1' }))).not.toBe(throttleKey('team', 'Альфа', req({ 'x-forwarded-for': '2.2.2.2' })));
    expect(throttleKey('team', 'Альфа', req())).not.toBe(throttleKey('team', 'Бета', req()));
    expect(throttleKey('admin', 'x', req())).not.toBe(throttleKey('team', 'x', req()));
  });
  test('длинные названия не раздувают ключ', () => {
    expect(throttleKey('team', 'я'.repeat(5000), req()).length).toBeLessThan(260);
    expect(throttleKey('team', 'a', req({ 'x-forwarded-for': 'z'.repeat(5000) })).length).toBeLessThan(260);
  });
});

maybe('ограничение попыток входа', () => {
  let sql: Sql;
  beforeAll(async () => {
    sql = await freshDb();
    process.env.DATABASE_URL = urlOf(sql);
    process.env.SESSION_SECRET = 'test-secret-test-secret-test-secret-1234';
    process.env.ADMIN_PASSWORD = 'учитель-2026';
    const { gameId } = await createGame(sql, { name: 'Занятие', seed: 4 });
    for (const name of ['Альфа', 'Бета', 'Гамма', 'Дельта']) await addBank(sql, gameId, { name, passwordHash: hashPassword('пароль') });
  }, 120_000);
  afterAll(async () => { delete process.env.ADMIN_PASSWORD; await closeRuntime(); await closeDb(sql); });
  const rows = async (like: string) => (await sql`select count(*)::int as n from banker.login_attempts where key like ${like}`)[0].n as number;

  test('10 неверных паролей подряд блокируют вход: 11-я попытка с верным паролем получает 429 и срок ожидания', async () => {
    const ip = '10.0.0.1';
    for (let i = 0; i < 10; i++) expect((await team('Альфа', `не тот ${i}`, ip)).status).toBe(401);
    const res = await team('Альфа', 'пароль', ip);
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error.code).toBe('too_many_attempts');
    expect(body.error.message).toMatch(/^Слишком много попыток входа\. Подождите \d+ мин и попробуйте снова\.$/);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  test('блокировка не зависит от того, существует ли команда: ответ тот же', async () => {
    const ip = '10.0.0.2';
    for (let i = 0; i < 10; i++) await team('Нет такой', `x${i}`, ip);
    const res = await team('Нет такой', 'пароль', ip);
    expect(res.status).toBe(429);
    expect((await res.json()).error.message).toMatch(/Подождите \d+ мин/);
  });

  test('другой адрес и другая команда не заблокированы', async () => {
    const ip = '10.0.0.3';
    for (let i = 0; i < 10; i++) await team('Бета', `x${i}`, ip);
    expect((await team('Бета', 'пароль', ip)).status).toBe(429);
    expect((await team('Бета', 'пароль', '10.0.0.99')).status).toBe(200);
    expect((await team('Гамма', 'пароль', ip)).status).toBe(200);
  });

  test('через 10 минут блокировка снимается, успешный вход очищает счётчик', async () => {
    const ip = '10.0.0.4';
    for (let i = 0; i < 10; i++) await team('Гамма', `x${i}`, ip);
    expect((await team('Гамма', 'пароль', ip)).status).toBe(429);
    await sql`update banker.login_attempts set at = at - interval '11 minutes' where key like ${'%|' + ip}`;
    expect((await team('Гамма', 'пароль', ip)).status).toBe(200);
    expect(await rows('%|' + ip)).toBe(0);
  });

  test('успех до исчерпания лимита сбрасывает счётчик: 5 неудач, вход, ещё 9 неудач — всё ещё не блокировка', async () => {
    const ip = '10.0.0.5';
    for (let i = 0; i < 5; i++) await team('Дельта', `x${i}`, ip);
    expect((await team('Дельта', 'пароль', ip)).status).toBe(200);
    for (let i = 0; i < 9; i++) expect((await team('Дельта', `y${i}`, ip)).status).toBe(401);
    expect((await team('Дельта', 'пароль', ip)).status).toBe(200);
  });

  test('ошибки формата (400) попытками не считаются', async () => {
    const ip = '10.0.0.6';
    for (let i = 0; i < 15; i++) expect((await login(post('/api/login', { team: 'Альфа' }, ip))).status).toBe(400);
    expect(await rows('%|' + ip)).toBe(0);
    expect((await team('Альфа', 'пароль', ip)).status).toBe(200);
  });

  test('двадцать одновременных неверных попыток — только 401/429, без 500', async () => {
    const ip = '10.0.0.7';
    const res = await Promise.all(Array.from({ length: 20 }, (_, i) => team('Альфа', `p${i}`, ip)));
    for (const r of res) expect([401, 429]).toContain(r.status);
    expect((await team('Альфа', 'пароль', ip)).status).toBe(429);
  });

  test('записи старше часа удаляются при проверке', async () => {
    await sql`insert into banker.login_attempts (key, at) values ('team:старый|1.1.1.1', now() - interval '2 hours')`;
    await team('Бета', 'пароль', '10.0.0.8');
    expect(await rows('team:старый|%')).toBe(0);
  });

  test('администратор: те же правила, ключ отдельный от команд', async () => {
    const ip = '10.0.1.1';
    for (let i = 0; i < 10; i++) expect((await admin(`не тот ${i}`, ip)).status).toBe(401);
    const res = await admin('учитель-2026', ip);
    expect(res.status).toBe(429);
    expect((await res.json()).error.message).toMatch(/Подождите \d+ мин/);
    expect((await admin('учитель-2026', '10.0.1.2')).status).toBe(200);
    expect((await team('Альфа', 'пароль', ip)).status).toBe(200); // вход команд с того же адреса не задет
    await sql`update banker.login_attempts set at = at - interval '11 minutes' where key = ${'admin|' + ip}`;
    expect((await admin('учитель-2026', ip)).status).toBe(200);
    expect(await rows('admin|' + ip)).toBe(0);
  });
});
