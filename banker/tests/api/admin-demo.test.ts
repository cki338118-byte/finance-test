import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { signAdminSession } from '../../src/server/auth';
import { closeRuntime } from '../../src/server/runtime';
import { POST as login } from '../../src/app/api/login/route';
import { POST as createDemo } from '../../src/app/api/admin/demo/route';
import { GET as listGames } from '../../src/app/api/admin/games/route';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const SECRET = 'test-secret-test-secret-test-secret-1234';
const req = (body?: unknown, cookie?: string) => new Request('http://localhost/api/admin/demo', {
  method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
});

maybe('демо-игра через API администратора', () => {
  let sql: Sql;
  let admin: string;
  const games = async () => (await (await listGames(new Request('http://localhost/x', { headers: { cookie: admin } }))).json()).games as { id: string; name: string; status: string; day: number; teams: number }[];

  beforeAll(async () => {
    sql = await freshDb();
    process.env.DATABASE_URL = urlOf(sql);
    process.env.SESSION_SECRET = SECRET;
    admin = `banker_admin=${await signAdminSession(SECRET)}`;
  }, 120_000);
  afterAll(async () => { await closeRuntime(); await closeDb(sql); });

  test('без входа администратора — 401, игра не создаётся; игрок с cookie команды тоже не проходит', async () => {
    expect((await createDemo(req({}))).status).toBe(401);
    expect((await createDemo(req({}, 'banker_session=not-a-real-token'))).status).toBe(401);
    expect(await games()).toEqual([]);
  });

  test.each([
    ['лишнее поле', { stopDay: 5 }], ['массив', []], ['строка', '"демо"'], ['не JSON', '{{'], ['число', '5'],
  ])('неверное тело (%s) — 400, игра не создаётся', async (_n, body) => {
    const res = await createDemo(req(body, admin));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/[А-Яа-я]/);
    expect(await games()).toEqual([]);
  });

  test('успех: 201, пять команд с паролями и описаниями, игра идёт на 12-м дне; пароль демо-команды входит на странице игрока', async () => {
    const res = await createDemo(req({}, admin));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.stoppedAtDay).toBe(12);
    expect(body.skipped).toEqual([]);
    expect(body.teams.map((t: { name: string }) => t.name)).toEqual(['Осторожный', 'Кредитный', 'Межбанковский', 'Рисковый', 'Сбалансированный']);
    for (const t of body.teams) {
      expect(t.password).toMatch(/^\S{6,}$/);
      expect(t.style.length).toBeGreaterThan(20);
    }
    const list = await games();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: body.gameId, name: 'Демо-игра', status: 'running', day: 12, teams: 5 });
    const enter = await login(new Request('http://localhost/api/login', { method: 'POST', body: JSON.stringify({ team: 'Рисковый', password: body.teams[3].password }) }));
    expect(enter.status).toBe(200);
  });

  test('демо не идемпотентно: второе нажатие создаёт вторую игру; пароли в базе — только хэши', async () => {
    const res = await createDemo(req({}, admin));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(await games()).toHaveLength(2);
    const hashes = await sql`select password_hash from banker.banks where game_id = ${body.gameId}`;
    for (const t of body.teams) for (const h of hashes) expect(String(h.password_hash)).not.toContain(t.password);
  });
});
