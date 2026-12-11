import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { signAdminSession } from '../../src/server/auth';
import { closeRuntime } from '../../src/server/runtime';
import { startGame } from '../../src/server/service';
import { POST as login } from '../../src/app/api/login/route';
import { GET as listGames, POST as createGame } from '../../src/app/api/admin/games/route';
import { DELETE as deleteGame } from '../../src/app/api/admin/games/[gameId]/route';
import { GET as overview } from '../../src/app/api/bank/overview/route';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const SECRET = 'test-secret-test-secret-test-secret-1234';
const send = (method: string, path: string, body?: unknown, cookie?: string) => new Request(`http://localhost${path}`, {
  method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
  body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
});
const params = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0];

maybe('удаление игры (API администратора)', () => {
  let sql: Sql;
  let admin: string;

  const makeGame = async (name: string, teams: string[]) => {
    const res = await createGame(send('POST', '/api/admin/games', { name, totalDays: 30, teams }, admin));
    expect(res.status).toBe(201);
    return (await res.json()) as { gameId: string; teams: { bankId: string; name: string; password: string }[] };
  };
  const del = (gameId: string, body: unknown, cookie = admin) => deleteGame(send('DELETE', `/api/admin/games/${gameId}`, body, cookie), params({ gameId }));
  const gameIds = async () => ((await (await listGames(send('GET', '/api/admin/games', undefined, admin))).json()).games as { id: string }[]).map((g) => g.id);
  const rowsOf = async (gameId: string) => {
    const [r] = await sql`select
      (select count(*)::int from banker.games where id = ${gameId}) as games,
      (select count(*)::int from banker.banks where game_id = ${gameId}) as banks,
      (select count(*)::int from banker.entries e join banker.banks b on b.id = e.bank_id where b.game_id = ${gameId}) as entries`;
    return r as { games: number; banks: number; entries: number };
  };

  beforeAll(async () => {
    sql = await freshDb();
    process.env.DATABASE_URL = urlOf(sql);
    process.env.SESSION_SECRET = SECRET;
    admin = `banker_admin=${await signAdminSession(SECRET)}`;
  }, 120_000);
  afterAll(async () => { await closeRuntime(); await closeDb(sql); });

  test('без входа администратора — 401, игра на месте (cookie команды тоже не проходит)', async () => {
    const g = await makeGame('Чужая', ['Альфа']);
    expect((await del(g.gameId, { confirmName: 'Чужая' }, '')).status).toBe(401);
    expect((await del(g.gameId, { confirmName: 'Чужая' }, 'banker_session=not-a-real-token')).status).toBe(401);
    expect((await rowsOf(g.gameId)).games).toBe(1);
  });

  test.each([
    ['пустой объект', {}], ['лишнее поле', { confirmName: 'Проба', force: true }], ['не строка', { confirmName: 5 }],
    ['массив', []], ['не JSON', '{{'],
  ])('неверное тело (%s) — 400 по-русски, игра на месте', async (_n, body) => {
    const g = await makeGame('Проба', ['Альфа']);
    const res = await del(g.gameId, body);
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/[А-Яа-я]/);
    expect((await rowsOf(g.gameId)).games).toBe(1);
  });

  test('название не совпадает — 400 с подсказкой, ничего не удалено', async () => {
    const g = await makeGame('Занятие 1', ['Альфа']);
    const res = await del(g.gameId, { confirmName: 'Занятие 2' });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toContain('Занятие 1');
    expect((await rowsOf(g.gameId)).games).toBe(1);
  });

  test('несуществующая игра и мусорный id — 404', async () => {
    expect((await del('00000000-0000-4000-8000-000000000000', { confirmName: 'x' })).status).toBe(404);
    expect((await del('not-a-uuid', { confirmName: 'x' })).status).toBe(404);
  });

  test('идущая игра удаляется целиком: банки и проводки исчезают, команды больше не могут войти, другие игры не тронуты', async () => {
    const keep = await makeGame('Остаётся', ['Север', 'Юг']);
    const g = await makeGame('Удаляемая', ['Альфа', 'Бета']);
    await startGame(sql, g.gameId);
    const alpha = cookieOf(await login(send('POST', '/api/login', { team: 'Альфа', password: g.teams[0].password })));
    expect((await overview(send('GET', '/api/bank/overview', undefined, alpha))).status).toBe(200);
    const before = await rowsOf(g.gameId);
    expect(before.banks).toBe(2);
    expect(before.entries).toBeGreaterThan(0);
    const keptBefore = await rowsOf(keep.gameId);

    const res = await del(g.gameId, { confirmName: '  Удаляемая ' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true });

    expect(await rowsOf(g.gameId)).toEqual({ games: 0, banks: 0, entries: 0 });
    expect(await gameIds()).not.toContain(g.gameId);
    expect(await gameIds()).toContain(keep.gameId);
    expect(await rowsOf(keep.gameId)).toEqual(keptBefore);
    expect((await overview(send('GET', '/api/bank/overview', undefined, alpha))).status).toBe(401);
    expect((await login(send('POST', '/api/login', { team: 'Альфа', password: g.teams[0].password }))).status).not.toBe(200);
    expect((await del(g.gameId, { confirmName: 'Удаляемая' })).status).toBe(404); // повторное удаление
  });
});
