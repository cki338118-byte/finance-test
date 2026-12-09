import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { signAdminSession } from '../../src/server/auth';
import { closeRuntime } from '../../src/server/runtime';
import { BOT_STYLES } from '../../src/server/bot';
import { POST as login } from '../../src/app/api/login/route';
import { GET as listGames, POST as createGame } from '../../src/app/api/admin/games/route';
import { GET as gamePanel } from '../../src/app/api/admin/games/[gameId]/route';
import { POST as addBot } from '../../src/app/api/admin/games/[gameId]/bots/route';
import { POST as start } from '../../src/app/api/admin/games/[gameId]/start/route';
import { POST as closeDayRoute } from '../../src/app/api/admin/games/[gameId]/close-day/route';
import { POST as advance } from '../../src/app/api/admin/games/[gameId]/advance/route';
import { POST as resetPassword } from '../../src/app/api/admin/banks/[bankId]/password/route';
import { POST as enter } from '../../src/app/api/admin/games/[gameId]/banks/[bankId]/view/route';
import { GET as overview } from '../../src/app/api/bank/overview/route';
import { GET as rating } from '../../src/app/api/rating/route';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const SECRET = 'test-secret-test-secret-test-secret-1234';
const send = (method: string, path: string, body?: unknown, cookie?: string) => new Request(`http://localhost${path}`, {
  method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
  body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
});
const params = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0];

maybe('бот в панели преподавателя (API)', () => {
  let sql: Sql;
  let admin: string;

  const newGame = async (teams = ['Альфа']) => {
    const res = await createGame(send('POST', '/api/admin/games', { name: 'Игра с ботом', totalDays: 30, teams }, admin));
    expect(res.status).toBe(201);
    return (await res.json()) as { gameId: string; teams: { bankId: string; name: string; password: string }[] };
  };
  const add = (gameId: string, body: unknown, cookie = admin) => addBot(send('POST', `/api/admin/games/${gameId}/bots`, body, cookie), params({ gameId }));
  const panel = async (gameId: string) => (await (await gamePanel(send('GET', `/api/admin/games/${gameId}`, undefined, admin), params({ gameId }))).json()) as { game: { teams: number }; banks: { id: string; name: string; bot: { style: string; title: string } | null }[] };
  const ops = async (bankId: string) => (await sql`select count(*)::int as n from banker.operations where bank_id = ${bankId}`)[0].n as number;

  beforeAll(async () => {
    sql = await freshDb();
    process.env.DATABASE_URL = urlOf(sql);
    process.env.SESSION_SECRET = SECRET;
    admin = `banker_admin=${await signAdminSession(SECRET)}`;
  }, 120_000);
  afterAll(async () => { await closeRuntime(); await closeDb(sql); });

  test('без входа администратора — 401, бот не создаётся; cookie игрока тоже не проходит', async () => {
    const g = await newGame();
    expect((await add(g.gameId, { style: 'careful' }, '')).status).toBe(401);
    expect((await add(g.gameId, { style: 'careful' }, 'banker_session=not-a-real-token')).status).toBe(401);
    expect((await panel(g.gameId)).banks.filter((b) => b.bot)).toEqual([]);
  });

  test.each([
    ['пустой объект', {}], ['неизвестный стиль', { style: 'умный' }], ['лишнее поле', { style: 'careful', name: 'Вася' }],
    ['не строка', { style: 5 }], ['массив', []], ['не JSON', '{{'],
  ])('неверное тело (%s) — 400 по-русски, бота нет', async (_n, body) => {
    const g = await newGame();
    const res = await add(g.gameId, body);
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/[А-Яа-я]/);
    expect((await panel(g.gameId)).banks.filter((b) => b.bot)).toEqual([]);
  });

  test.each(['careful', 'balanced', 'bold'] as const)('«%s»: бот добавлен, виден в панели со стилем, команд становится на одну больше', async (style) => {
    const g = await newGame(['Альфа', 'Бета']);
    const res = await add(g.gameId, { style });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({ name: BOT_STYLES[style].title, style });
    const p = await panel(g.gameId);
    expect(p.game.teams).toBe(3);
    const row = p.banks.find((b) => b.id === body.bankId)!;
    expect(row.bot).toMatchObject({ style, title: BOT_STYLES[style].title });
    expect(p.banks.filter((b) => !b.bot).map((b) => b.name).sort()).toEqual(['Альфа', 'Бета']);
    expect(JSON.stringify(body)).not.toMatch(/password|hash/i);
  });

  test('второй бот в игре — 409; игра идёт — 409; чужой и мусорный адрес — 404', async () => {
    const g = await newGame();
    expect((await add(g.gameId, { style: 'careful' })).status).toBe(201);
    const second = await add(g.gameId, { style: 'bold' });
    expect(second.status).toBe(409);
    expect((await second.json()).error.message).toMatch(/уже есть бот/);
    const late = await newGame();
    await start(send('POST', `/api/admin/games/${late.gameId}/start`, {}, admin), params({ gameId: late.gameId }));
    expect((await add(late.gameId, { style: 'careful' })).status).toBe(409);
    expect((await add('00000000-0000-4000-8000-000000000000', { style: 'careful' })).status).toBe(404);
    expect((await add('not-a-uuid', { style: 'careful' })).status).toBe(404);
  });

  test('войти в бота нельзя ни под каким паролем, пароль не сбрасывается, а «зайти в банк» администратором работает', async () => {
    const g = await newGame();
    const bot = await (await add(g.gameId, { style: 'balanced' })).json();
    for (const password of ['bot', 'x', g.teams[0].password]) {
      expect((await login(send('POST', '/api/login', { team: bot.name, password }))).status, password).toBe(401);
    }
    const reset = await resetPassword(send('POST', '/x', {}, admin), params({ bankId: bot.bankId }));
    expect(reset.status).toBe(409);
    expect((await reset.json()).error.message).toMatch(/бот/i);
    const view = await enter(send('POST', '/x', {}, admin), params({ gameId: g.gameId, bankId: bot.bankId }));
    expect(view.status).toBe(200);
    expect((await overview(send('GET', '/api/bank/overview', undefined, cookieOf(view)))).status).toBe(200);
  });

  test('«Закрыть день» и «Перейти к дню N» заставляют бота ходить; бот виден игрокам в рейтинге', async () => {
    const g = await newGame();
    const bot = await (await add(g.gameId, { style: 'balanced' })).json();
    await start(send('POST', `/api/admin/games/${g.gameId}/start`, {}, admin), params({ gameId: g.gameId }));
    expect(await ops(bot.bankId)).toBe(0);
    const closed = await closeDayRoute(send('POST', '/x', { expectedDay: 1 }, admin), params({ gameId: g.gameId }));
    expect(closed.status).toBe(200);
    const afterOne = await ops(bot.bankId);
    expect(afterOne).toBeGreaterThan(0);
    // повторное нажатие на тот же день: 409, операций не прибавилось
    const again = await closeDayRoute(send('POST', '/x', { expectedDay: 1 }, admin), params({ gameId: g.gameId }));
    expect(again.status).toBe(409);
    expect(await ops(bot.bankId)).toBe(afterOne);
    const jump = await advance(send('POST', '/x', { targetDay: 4 }, admin), params({ gameId: g.gameId }));
    expect(jump.status).toBe(200);
    expect(await ops(bot.bankId)).toBeGreaterThan(afterOne);
    expect((await listGames(send('GET', '/api/admin/games', undefined, admin)).then((r) => r.json())).games.find((x: { id: string }) => x.id === g.gameId).day).toBe(4);
    const alpha = cookieOf(await login(send('POST', '/api/login', { team: 'Альфа', password: g.teams[0].password })));
    const r = await (await rating(send('GET', '/api/rating', undefined, alpha))).json();
    expect(r.rows.map((x: { name: string }) => x.name)).toContain(bot.name);
  }, 120_000);
});
