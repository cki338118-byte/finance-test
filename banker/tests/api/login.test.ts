import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { D } from '../../src/engine/money';
import { hashPassword, signSession } from '../../src/server/auth';
import { fail, json, withBank } from '../../src/server/http';
import { closeRuntime } from '../../src/server/runtime';
import { GameStateError, addBank, createGame, startGame } from '../../src/server/service';
import { POST as login } from '../../src/app/api/login/route';
import { POST as logout } from '../../src/app/api/logout/route';
import { GET as me } from '../../src/app/api/me/route';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const SECRET = 'test-secret-test-secret-test-secret-1234';

const req = (path: string, init: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) =>
  new Request(`http://localhost${path}`, {
    method: init.method ?? 'POST',
    headers: { 'content-type': 'application/json', ...(init.cookie ? { cookie: init.cookie } : {}), ...init.headers },
    body: init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body),
  });
const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0];

maybe('вход и сессия через API', () => {
  let sql: Sql;
  let gameId: string;
  let bankId: string;

  beforeAll(async () => {
    sql = await freshDb();
    process.env.DATABASE_URL = urlOf(sql);
    process.env.SESSION_SECRET = SECRET;
    ({ gameId } = await createGame(sql, { name: 'Занятие' }));
    ({ bankId } = await addBank(sql, gameId, { name: 'Альфа', passwordHash: hashPassword('пароль-альфа') }));
    await startGame(sql, gameId);
  });
  afterAll(async () => { await closeRuntime(); await closeDb(sql); });

  test('верный вход: 200, cookie сессии, в теле нет хэша пароля', async () => {
    const res = await login(req('/api/login', { body: { team: 'Альфа', password: 'пароль-альфа' } }));
    expect(res.status).toBe(200);
    const set = res.headers.get('set-cookie')!;
    expect(set).toContain('banker_session=');
    expect(set).toContain('HttpOnly');
    expect(set).not.toContain('Secure');
    const text = await res.text();
    expect(text).not.toContain('scrypt');
    expect(JSON.parse(text)).toMatchObject({ ok: true, bank: { name: 'Альфа' } });
  });

  test('за https cookie помечается Secure', async () => {
    const res = await login(req('/api/login', { body: { team: 'Альфа', password: 'пароль-альфа' }, headers: { 'x-forwarded-proto': 'https' } }));
    expect(res.headers.get('set-cookie')).toContain('Secure');
  });

  test('неверный пароль и несуществующая команда неотличимы: одинаковый 401 и текст', async () => {
    const a = await login(req('/api/login', { body: { team: 'Альфа', password: 'не тот' } }));
    const b = await login(req('/api/login', { body: { team: 'Нет такой', password: 'пароль-альфа' } }));
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    const [ta, tb] = [await a.text(), await b.text()];
    expect(ta).toBe(tb);
    expect(JSON.parse(ta).error.message).toBe('Неверное название команды или пароль.');
    expect(a.headers.get('set-cookie')).toBeNull();
  });

  test('Review 1: мусорные тела входа — 400 с русским сообщением, не 500', async () => {
    const raws: string[] = [
      'не json', '[]', 'null', '"строка"', '{}',
      JSON.stringify({ team: 5, password: 'x' }), JSON.stringify({ team: 'Альфа' }), JSON.stringify({ team: 'Альфа', password: ['x'] }),
      JSON.stringify({ team: 'Альфа', password: 'x', extra: 1 }), JSON.stringify({ team: 'a'.repeat(500), password: 'x' }),
      JSON.stringify({ team: 'Альфа', password: 'x'.repeat(2000) }),
    ];
    for (const raw of raws) {
      const res = await login(req('/api/login', { body: raw }));
      expect(res.status, raw).toBe(400);
      expect(JSON.parse(await res.text()).error.message.length).toBeGreaterThan(5);
    }
  });

  test('слишком большое тело (больше 10 КБ) — 400/413 без чтения', async () => {
    const res = await login(req('/api/login', { body: JSON.stringify({ team: 'Альфа', password: 'x'.repeat(20_000) }) }));
    expect([400, 413]).toContain(res.status);
  });

  test('/api/me: данные банка и игры (день, сколько дней осталось)', async () => {
    const lg = await login(req('/api/login', { body: { team: 'Альфа', password: 'пароль-альфа' } }));
    const res = await me(req('/api/me', { method: 'GET', cookie: cookieOf(lg) }));
    expect(res.status).toBe(200);
    const body = JSON.parse(await res.text());
    expect(body.bank).toEqual({ id: bankId, name: 'Альфа', status: 'active' });
    expect(body.game).toMatchObject({ id: gameId, name: 'Занятие', status: 'running', day: 1, totalDays: 30, daysLeft: 30, daysInMonth: 30, lessonEnd: null });
  });

  test('осталось дней уменьшается по мере игры; на паузе и в конце — тоже корректно', async () => {
    await sql`update banker.games set current_day = 12 where id = ${gameId}`;
    const lg = await login(req('/api/login', { body: { team: 'Альфа', password: 'пароль-альфа' } }));
    const body = JSON.parse(await (await me(req('/api/me', { method: 'GET', cookie: cookieOf(lg) }))).text());
    expect(body.game.day).toBe(12);
    expect(body.game.daysLeft).toBe(19);
    await sql`update banker.games set current_day = 31 where id = ${gameId}`;
    expect(JSON.parse(await (await me(req('/api/me', { method: 'GET', cookie: cookieOf(lg) }))).text()).game.daysLeft).toBe(0);
    await sql`update banker.games set current_day = 1 where id = ${gameId}`;
  });

  test('без cookie, с подделкой, с просроченной и с чужим секретом — 401', async () => {
    expect((await me(req('/api/me', { method: 'GET' }))).status).toBe(401);
    const good = await signSession({ bankId, gameId }, SECRET);
    expect((await me(req('/api/me', { method: 'GET', cookie: `banker_session=${good.slice(0, -4)}AAAA` }))).status).toBe(401);
    expect((await me(req('/api/me', { method: 'GET', cookie: `banker_session=${await signSession({ bankId, gameId }, SECRET, -5)}` }))).status).toBe(401);
    expect((await me(req('/api/me', { method: 'GET', cookie: `banker_session=${await signSession({ bankId, gameId }, 'другой-секрет-другой-секрет-1234')}` }))).status).toBe(401);
    expect((await me(req('/api/me', { method: 'GET', cookie: `banker_session=${good}` }))).status).toBe(200);
  });

  test('Review 2: сессия на несуществующий банк или банк из другой игры недействительна', async () => {
    const ghost = await signSession({ bankId: '00000000-0000-4000-8000-000000000000', gameId }, SECRET);
    expect((await me(req('/api/me', { method: 'GET', cookie: `banker_session=${ghost}` }))).status).toBe(401);
    const other = await createGame(sql, { name: 'Другая' });
    const crossed = await signSession({ bankId, gameId: other.gameId }, SECRET);
    expect((await me(req('/api/me', { method: 'GET', cookie: `banker_session=${crossed}` }))).status).toBe(401);
  });

  test('выход удаляет cookie', async () => {
    const res = await logout(req('/api/logout'));
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
  });
});

maybe('обёртка withBank и ответы', () => {
  let sql: Sql;
  let gameId: string;
  let bankId: string;
  let cookie: string;
  beforeAll(async () => {
    sql = await freshDb();
    process.env.DATABASE_URL = urlOf(sql);
    process.env.SESSION_SECRET = SECRET;
    ({ gameId } = await createGame(sql, { name: 'Игра' }));
    ({ bankId } = await addBank(sql, gameId, { name: 'Бета', passwordHash: hashPassword('x') }));
    cookie = `banker_session=${await signSession({ bankId, gameId }, SECRET)}`;
  });
  afterAll(async () => { await closeRuntime(); await closeDb(sql); });

  test('исключение состояния игры → 409 с русским сообщением', async () => {
    const h = withBank(async () => { throw new GameStateError('Игра на паузе'); });
    const res = await h(req('/x', { method: 'GET', cookie }));
    expect(res.status).toBe(409);
    expect(JSON.parse(await res.text()).error.message).toBe('Игра на паузе');
  });

  test('неожиданное исключение → 500 без текста исключения', async () => {
    const h = withBank(async () => { throw new Error('СЕКРЕТНЫЕ ДЕТАЛИ: пароль базы'); });
    const res = await h(req('/x', { method: 'GET', cookie }));
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('СЕКРЕТНЫЕ');
    expect(JSON.parse(text).error.message).toBe('Что-то пошло не так. Попробуйте ещё раз.');
  });

  test('обработчик получает банк из сессии, а не из запроса', async () => {
    let seen = '';
    const h = withBank(async ({ bankId: b }) => { seen = b; return json({ ok: true }); });
    await h(req('/x?bankId=чужой', { method: 'GET', cookie }));
    expect(seen).toBe(bankId);
  });

  test('json(): Decimal превращается в строку, заголовки запрещают кеш', async () => {
    const res = json({ a: D('1.50'), nested: [D('0.1')] });
    expect(await res.text()).toBe('{"a":"1.5","nested":["0.1"]}');
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('content-type')).toContain('application/json');
    const f = fail(422, 'bad', 'Плохо', { blockers: [] });
    expect(f.status).toBe(422);
    expect(JSON.parse(await f.text())).toEqual({ error: { code: 'bad', message: 'Плохо' }, blockers: [] });
  });
});
