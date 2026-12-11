import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { hashPassword } from '../../src/server/auth';
import { loadGame } from '../../src/server/persistence';
import { closeRuntime } from '../../src/server/runtime';
import { addBank, createGame, startGame } from '../../src/server/service';
import { POST as login } from '../../src/app/api/login/route';
import { GET as me } from '../../src/app/api/me/route';
import { GET as rating } from '../../src/app/api/rating/route';
import { GET as overview } from '../../src/app/api/bank/overview/route';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const get = (path: string, cookie: string) => new Request(`http://localhost${path}`, { method: 'GET', headers: { cookie } });

maybe('параметры игры через API', () => {
  let sql: Sql;
  let gameId: string;
  let cookie: string;

  beforeAll(async () => {
    sql = await freshDb();
    process.env.DATABASE_URL = urlOf(sql);
    process.env.SESSION_SECRET = 'test-secret-test-secret-test-secret-1234';
    ({ gameId } = await createGame(sql, { name: 'Занятие', seed: 3 }));
    await addBank(sql, gameId, { name: 'Альфа', passwordHash: hashPassword('пароль') });
    await startGame(sql, gameId);
    const res = await login(new Request('http://localhost/api/login', { method: 'POST', body: JSON.stringify({ team: 'Альфа', password: 'пароль' }) }));
    cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
  }, 120_000);
  afterAll(async () => { await closeRuntime(); await closeDb(sql); });

  test('загрузка игры: параметры по умолчанию, пока в базе пусто', async () => {
    const ctx = await loadGame(sql, gameId);
    expect(ctx.options).toEqual({ randomDefaults: false, autoInspection: true, showRating: true, depositInsurance: false });
    expect((await (await rating(get('/api/rating', cookie))).json()).rows).toHaveLength(1);
    expect((await (await me(get('/api/me', cookie))).json()).game.showRating).toBe(true);
  });

  test('рейтинг скрыт: 403 с русским текстом, /api/me сообщает об этом, остальное работает', async () => {
    await sql`update banker.games set options = '{"showRating": false}'::jsonb where id = ${gameId}`;
    const res = await rating(get('/api/rating', cookie));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe('rating_hidden');
    expect(body.error.message).toBe('Преподаватель скрыл рейтинг до конца игры.');
    expect(body.rows).toBeUndefined();
    expect((await (await me(get('/api/me', cookie))).json()).game.showRating).toBe(false);
    expect((await overview(get('/api/bank/overview', cookie))).status).toBe(200);
    expect((await loadGame(sql, gameId)).options.showRating).toBe(false);
  });

  test('мусор в параметрах базы не ломает игру: неизвестные и не булевы значения игнорируются', async () => {
    await sql`update banker.games set options = '{"showRating": "no", "randomDefaults": 1, "x": true}'::jsonb where id = ${gameId}`;
    expect((await loadGame(sql, gameId)).options).toEqual({ randomDefaults: false, autoInspection: true, showRating: true, depositInsurance: false });
  });
});
