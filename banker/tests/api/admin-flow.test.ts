import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BN } from '../../src/engine/money';
import { signAdminSession } from '../../src/server/auth';
import { closeRuntime } from '../../src/server/runtime';
import { createGame as createGameService } from '../../src/server/service';
import { POST as login } from '../../src/app/api/login/route';
import { POST as createGame } from '../../src/app/api/admin/games/route';
import { POST as start } from '../../src/app/api/admin/games/[gameId]/start/route';
import { POST as pause } from '../../src/app/api/admin/games/[gameId]/pause/route';
import { POST as resume } from '../../src/app/api/admin/games/[gameId]/resume/route';
import { POST as closeDay } from '../../src/app/api/admin/games/[gameId]/close-day/route';
import { POST as advance } from '../../src/app/api/admin/games/[gameId]/advance/route';
import { POST as lessonTimer } from '../../src/app/api/admin/games/[gameId]/lesson-timer/route';
import { POST as options } from '../../src/app/api/admin/games/[gameId]/options/route';
import { POST as verifyBalance } from '../../src/app/api/admin/games/[gameId]/verify-balance/route';
import { POST as closeRound } from '../../src/app/api/admin/games/[gameId]/close-round/route';
import { GET as me } from '../../src/app/api/me/route';
import { POST as commit } from '../../src/app/api/bank/commit/route';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const SECRET = 'test-secret-test-secret-test-secret-1234';
const post = (path: string, body: unknown, cookie?: string) => new Request(`http://localhost${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
});
const get = (path: string, cookie: string) => new Request(`http://localhost${path}`, { headers: { cookie } });
const ctx = (gameId: string) => ({ params: Promise.resolve({ gameId }) });
const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0];

maybe('ход игры (API администратора)', () => {
  let sql: Sql;
  let admin: string;

  /** `cookie: null` — запрос без входа (значение undefined заменилось бы администратором по умолчанию). */
  const act = (route: typeof start, gameId: string, body: unknown = {}, cookie: string | null = admin) => route(post('/x', body, cookie ?? undefined), ctx(gameId));
  const newGame = async (teams = ['Альфа', 'Бета'], totalDays = 10) => {
    const res = await createGame(post('/api/admin/games', { name: 'Игра', totalDays, teams }, admin));
    expect(res.status).toBe(201);
    const j = await res.json() as { gameId: string; teams: { bankId: string; name: string; password: string }[] };
    return j;
  };
  const gameRow = async (gameId: string) => (await sql`select status, current_day from banker.games where id = ${gameId}`)[0];
  const player = async (name: string, password: string) => cookieOf(await login(post('/api/login', { team: name, password })));
  const meOf = async (cookie: string) => (await (await me(get('/api/me', cookie))).json()).game;

  beforeAll(async () => {
    sql = await freshDb();
    process.env.DATABASE_URL = urlOf(sql);
    process.env.SESSION_SECRET = SECRET;
    admin = `banker_admin=${await signAdminSession(SECRET)}`;
  }, 120_000);
  afterAll(async () => { await closeRuntime(); await closeDb(sql); });

  test('все маршруты требуют входа администратора', async () => {
    const { gameId } = await newGame();
    for (const [name, route] of Object.entries({ start, pause, resume, closeDay, advance, lessonTimer, options, verifyBalance, closeRound })) {
      expect((await act(route as typeof start, gameId, {}, null)).status, name).toBe(401);
    }
  });

  test('полный цикл: старт, операции, пауза (операции закрыты), продолжение, закрытие дня; повторные нажатия — 409', async () => {
    const { gameId, teams } = await newGame();
    const [alpha] = teams;
    expect((await act(start, gameId)).status).toBe(200);
    expect((await gameRow(gameId))).toMatchObject({ status: 'running', current_day: 1 });
    const again = await act(start, gameId);
    expect(again.status).toBe(409);
    expect((await again.json()).error.message).toBe('Игра уже начата');

    const cookie = await player(alpha.name, alpha.password);
    const deal = (key: string) => commit(post('/api/bank/commit', { input: { type: 'raise', instrument: 'deposit_corp', amount: BN(1).toFixed(2), termDays: 30 }, idempotencyKey: key }, cookie));
    expect((await deal('key-flow-0001')).status).toBe(200);

    expect((await act(pause, gameId)).status).toBe(200);
    expect((await gameRow(gameId)).status).toBe('paused');
    expect((await act(pause, gameId)).status).toBe(409);
    const blocked = await deal('key-flow-0002');
    expect(blocked.status).toBe(422);
    expect((await blocked.json()).error.message).toContain('Игра на паузе');
    expect((await act(resume, gameId)).status).toBe(200);
    expect((await act(resume, gameId)).status).toBe(409);

    const closed = await act(closeDay, gameId, { expectedDay: 1 });
    expect(closed.status).toBe(200);
    expect(await closed.json()).toEqual({ closedDay: 1, currentDay: 2 });
    const stale = await act(closeDay, gameId, { expectedDay: 1 });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error.code).toBe('stale_day');
    expect((await meOf(cookie)).day).toBe(2);
  });

  test('два одновременных закрытия одного дня: ровно один успех и один отказ, закрыт один день', async () => {
    const { gameId } = await newGame(['Параллель']);
    await act(start, gameId);
    const res = await Promise.all([act(closeDay, gameId, { expectedDay: 1 }), act(closeDay, gameId, { expectedDay: 1 })]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await gameRow(gameId)).current_day).toBe(2);
    expect((await sql`select count(*)::int as n from banker.day_closings where game_id = ${gameId}`)[0].n).toBe(1);
  });

  test('«Перейти к дню N» идёт порциями по три дня и продолжается с места обрыва; назад и за пределы игры нельзя', async () => {
    const { gameId } = await newGame(['Переход'], 10);
    await act(start, gameId);
    const first = await (await act(advance, gameId, { targetDay: 7 })).json();
    expect(first).toEqual({ closedDays: [1, 2, 3], currentDay: 4, done: false });
    const second = await (await act(advance, gameId, { targetDay: 7 })).json();
    expect(second).toEqual({ closedDays: [4, 5, 6], currentDay: 7, done: true });
    expect(await (await act(advance, gameId, { targetDay: 7 })).json()).toEqual({ closedDays: [], currentDay: 7, done: true });
    const back = await act(advance, gameId, { targetDay: 3 });
    expect(back.status).toBe(400);
    expect((await back.json()).error.message).toContain('Назад по времени');
    const beyond = await act(advance, gameId, { targetDay: 12 });
    expect(beyond.status).toBe(400);
    expect((await beyond.json()).error.message).toContain('10');
    expect(await (await act(advance, gameId, { targetDay: 11 })).json()).toEqual({ closedDays: [7, 8, 9], currentDay: 10, done: false });
    expect(await (await act(advance, gameId, { targetDay: 11 })).json()).toEqual({ closedDays: [10], currentDay: 11, done: true });
    expect((await gameRow(gameId)).status).toBe('paused'); // все дни закрыты — ждём закрытия раунда
    expect((await act(closeDay, gameId, { expectedDay: 11 })).status).toBe(409);
  });

  test('таймер занятия: задаётся в минутах, сбрасывается null, неверные значения — 400', async () => {
    const { gameId, teams } = await newGame(['Таймер']);
    await act(start, gameId);
    const cookie = await player(teams[0].name, teams[0].password);
    expect((await act(lessonTimer, gameId, { minutes: 45 })).status).toBe(200);
    const end = Date.parse((await meOf(cookie)).lessonEnd);
    expect(Math.abs(end - (Date.now() + 45 * 60_000))).toBeLessThan(120_000);
    expect((await act(lessonTimer, gameId, { minutes: null })).status).toBe(200);
    expect((await meOf(cookie)).lessonEnd).toBeNull();
    for (const bad of [{ minutes: 0 }, { minutes: 241 }, { minutes: 'x' }, { minutes: 1.5 }, {}, { minutes: 5, extra: 1 }, [], '{{']) {
      expect((await act(lessonTimer, gameId, bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });

  test('параметры игры: меняются только известные булевы ключи; рейтинг скрывается у игроков', async () => {
    const { gameId, teams } = await newGame(['Параметры']);
    await act(start, gameId);
    const cookie = await player(teams[0].name, teams[0].password);
    const res = await act(options, gameId, { showRating: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ randomDefaults: false, autoInspection: true, showRating: false, depositInsurance: false });
    expect((await meOf(cookie)).showRating).toBe(false);
    expect(await (await act(options, gameId, { randomDefaults: true, showRating: true })).json()).toEqual({ randomDefaults: true, autoInspection: true, showRating: true, depositInsurance: false });
    for (const bad of [{}, { hack: true }, { showRating: 'yes' }, { showRating: 1 }, [], 'null', { showRating: true, extra: 1 }]) {
      expect((await act(options, gameId, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await meOf(cookie)).showRating).toBe(true);
  });

  test('проверка баланса и закрытие раунда: порча видна по названию банка, раунд не закрывается, после исправления закрывается с рейтингом', async () => {
    const { gameId, teams } = await newGame(['Честная', 'Испорченная'], 5);
    await act(start, gameId);
    expect(await (await act(verifyBalance, gameId)).json()).toMatchObject({ ok: true });
    const early = await act(closeRound, gameId);
    expect(early.status).toBe(409);
    expect((await early.json()).error.message).toBe('Не все дни закрыты');
    await act(advance, gameId, { targetDay: 6 });
    await act(advance, gameId, { targetDay: 6 });
    expect((await gameRow(gameId)).current_day).toBe(6);

    const broken = teams[1];
    const [loan] = await sql`select id, principal::text as principal from banker.deals where bank_id = ${broken.bankId} and kind = 'loan' and status = 'active' limit 1`;
    await sql`update banker.deals set principal = principal + 1000 where id = ${loan.id}`;
    const report = await (await act(verifyBalance, gameId)).json();
    expect(report.ok).toBe(false);
    const bad = report.banks.find((b: { name: string }) => b.name === 'Испорченная');
    expect(bad.subledgerDiffs.length).toBeGreaterThan(0);
    expect(report.banks.find((b: { name: string }) => b.name === 'Честная').subledgerDiffs).toEqual([]);
    const refused = await act(closeRound, gameId);
    expect(refused.status).toBe(409);
    const refusedBody = await refused.json();
    expect(refusedBody.error.code).toBe('balance_mismatch');
    expect(refusedBody.error.message).toContain('Испорченная');
    expect((await gameRow(gameId)).status).not.toBe('finished');

    await sql`update banker.deals set principal = ${loan.principal} where id = ${loan.id}`;
    expect(await (await act(verifyBalance, gameId)).json()).toMatchObject({ ok: true });
    const done = await act(closeRound, gameId);
    expect(done.status).toBe(200);
    const { ranking } = await done.json();
    expect(ranking).toHaveLength(2);
    expect(ranking.map((r: { rank: number }) => r.rank)).toEqual([1, 2]);
    expect(Number(ranking[0].netProfit)).toBeGreaterThanOrEqual(Number(ranking[1].netProfit));
    expect((await gameRow(gameId)).status).toBe('finished');
    expect((await act(closeRound, gameId)).status).toBe(409);
  });

  test('банк без лицензии в итоговом рейтинге внизу и вне зачёта', async () => {
    const { gameId, teams } = await newGame(['Живой', 'Отозванный'], 5);
    await act(start, gameId);
    await act(advance, gameId, { targetDay: 6 });
    await act(advance, gameId, { targetDay: 6 });
    await sql`update banker.banks set status = 'revoked' where id = ${teams[1].bankId}`;
    const { ranking } = await (await act(closeRound, gameId)).json();
    expect(ranking.map((r: { name: string; rank: number | null }) => [r.name, r.rank])).toEqual([['Живой', 1], ['Отозванный', null]]);
  });

  test('запуск без команд — 409; несуществующая и мусорная игра — 404; мусорные тела — 400', async () => {
    const { gameId: empty } = await createGameService(sql, { name: 'Пустая', seed: 1 });
    const res = await act(start, empty);
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe('Добавьте хотя бы одну команду');
    for (const id of ['00000000-0000-4000-8000-000000000000', 'не-uuid']) {
      for (const [name, route] of Object.entries({ start, pause, resume, closeDay, advance, lessonTimer, options, verifyBalance, closeRound })) {
        expect((await act(route as typeof start, id, { expectedDay: 1, targetDay: 2, minutes: 5, showRating: true })).status, `${name} ${id}`).toBe(404);
      }
    }
    const { gameId } = await newGame(['Мусор']);
    await act(start, gameId);
    for (const bad of ['{{', [], 'null', {}, { expectedDay: '1' }, { expectedDay: 0 }, { expectedDay: 1.5 }, { expectedDay: 1, extra: 1 }]) {
      expect((await act(closeDay, gameId, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    for (const bad of ['{{', [], {}, { targetDay: 'x' }, { targetDay: 0 }, { targetDay: 2, extra: 1 }]) {
      expect((await act(advance, gameId, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await gameRow(gameId)).current_day).toBe(1);
  });
});
