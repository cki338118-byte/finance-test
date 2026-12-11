import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { signAdminSession } from '../../src/server/auth';
import { closeRuntime } from '../../src/server/runtime';
import { startGame } from '../../src/server/service';
import { POST as login } from '../../src/app/api/login/route';
import { POST as createGame } from '../../src/app/api/admin/games/route';
import { GET as dashboard } from '../../src/app/api/admin/games/[gameId]/route';
import { POST as view } from '../../src/app/api/admin/games/[gameId]/banks/[bankId]/view/route';
import { POST as resetPassword } from '../../src/app/api/admin/banks/[bankId]/password/route';
import { GET as overview } from '../../src/app/api/bank/overview/route';
import { POST as commit } from '../../src/app/api/bank/commit/route';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const SECRET = 'test-secret-test-secret-test-secret-1234';
const post = (path: string, body: unknown, cookie?: string) => new Request(`http://localhost${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body),
});
const get = (path: string, cookie?: string) => new Request(`http://localhost${path}`, { headers: cookie ? { cookie } : {} });
const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0];

maybe('панель игры: таблица банков и «зайти в банк»', () => {
  let sql: Sql;
  let admin: string;
  let gameId: string;
  let teams: { bankId: string; name: string; password: string }[];
  let otherGame: { gameId: string; teams: { bankId: string }[] };

  /** `cookie: null` — запрос без входа (undefined заменился бы значением по умолчанию). */
  const table = (id: string, cookie: string | null = admin) => dashboard(get('/x', cookie ?? undefined), { params: Promise.resolve({ gameId: id }) });
  const enter = (id: string, bankId: string, cookie: string | null = admin) => view(post('/x', {}, cookie ?? undefined), { params: Promise.resolve({ gameId: id, bankId }) });

  beforeAll(async () => {
    sql = await freshDb();
    process.env.DATABASE_URL = urlOf(sql);
    process.env.SESSION_SECRET = SECRET;
    admin = `banker_admin=${await signAdminSession(SECRET)}`;
    const names = Array.from({ length: 25 }, (_, i) => `Команда ${i + 1}`);
    const made = await (await createGame(post('/api/admin/games', { name: 'Большая игра', totalDays: 30, teams: names }, admin))).json();
    gameId = made.gameId;
    teams = made.teams;
    await startGame(sql, gameId);
    otherGame = await (await createGame(post('/api/admin/games', { name: 'Другая', totalDays: 30, teams: ['Чужая'] }, admin))).json();
  }, 240_000);
  afterAll(async () => { await closeRuntime(); await closeDb(sql); });

  test('без входа администратора и для несуществующей игры — 401 и 404', async () => {
    expect((await table(gameId, null)).status).toBe(401);
    expect((await enter(gameId, teams[0].bankId, null)).status).toBe(401);
    for (const id of ['00000000-0000-4000-8000-000000000000', 'не-uuid']) expect((await table(id)).status, id).toBe(404);
  });

  test('таблица из 25 команд строится быстро и содержит игру, параметры и все банки с цифрами', async () => {
    const t0 = Date.now();
    const res = await table(gameId);
    expect(Date.now() - t0).toBeLessThan(8000);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.game).toMatchObject({ id: gameId, name: 'Большая игра', status: 'running', day: 1, totalDays: 30, teams: 25 });
    expect(body.game.options).toEqual({ randomDefaults: false, autoInspection: true, showRating: true, depositInsurance: false });
    expect(body.banks).toHaveLength(25);
    for (const b of body.banks) {
      expect(b.traffic).toBe('green');
      expect(b.norms).toHaveLength(6);
      expect(b.nextGap).toBeNull();
      expect(b.capital).toMatch(/^\d+\.\d{2}$/);
    }
  });

  test('цифры таблицы совпадают с тем, что видит сама команда', async () => {
    const t = teams[3];
    const row = (await (await table(gameId)).json()).banks.find((b: { id: string }) => b.id === t.bankId);
    const cookie = cookieOf(await login(post('/api/login', { team: t.name, password: t.password })));
    const kpis = (await (await overview(get('/api/bank/overview', cookie))).json()).kpis as { key: string; value: string }[];
    const kpi = (k: string) => kpis.find((x) => x.key === k)!.value;
    expect(row.capital).toBe(kpi('equity'));
    expect(row.freeCash).toBe(kpi('free_cash'));
    expect(row.deposits).toBe(kpi('deposits'));
    expect(row.loans).toBe(kpi('loans'));
  });

  test('искусственный платёж в ближайшие дни делает банк красным и показывает ближайший разрыв', async () => {
    const t = teams[5];
    await sql`insert into banker.cash_flows (bank_id, due_day, kind, direction, amount, memo) values (${t.bankId}, 4, 'principal', 'out', ${'5000000000000.00'}, 'Тестовый платёж')`;
    const row = (await (await table(gameId)).json()).banks.find((b: { id: string }) => b.id === t.bankId);
    expect(row.traffic).toBe('red');
    expect(row.nextGap).toMatchObject({ day: 4, dayLabel: '4-го числа' });
    expect(Number(row.nextGap.shortfall)).toBeGreaterThan(0);
  });

  test('«зайти в банк»: cookie просмотра открывает именно этот банк на чтение, менять нельзя, живёт не дольше двух часов', async () => {
    const t = teams[0];
    const res = await enter(gameId, t.bankId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ redirect: '/bank' });
    const setCookie = res.headers.get('set-cookie')!;
    expect(setCookie).toContain('banker_session=');
    expect(Number(/Max-Age=(\d+)/.exec(setCookie)![1])).toBeLessThanOrEqual(7200);
    const cookie = cookieOf(res);
    expect((await overview(get('/api/bank/overview', cookie))).status).toBe(200);
    const blocked = await commit(post('/api/bank/commit', { input: { type: 'raise', instrument: 'deposit_corp', amount: '1000000000.00', termDays: 30 }, idempotencyKey: 'key-admin-view-1' }, cookie));
    expect(blocked.status).toBe(403);
    expect((await sql`select count(*)::int as n from banker.operations where bank_id = ${t.bankId}`)[0].n).toBe(0);
  });

  test('банк из другой игры и мусорные адреса — 404', async () => {
    expect((await enter(gameId, otherGame.teams[0].bankId)).status).toBe(404);
    expect((await enter(otherGame.gameId, teams[0].bankId)).status).toBe(404);
    expect((await enter(gameId, 'не-uuid')).status).toBe(404);
    expect((await enter('не-uuid', teams[0].bankId)).status).toBe(404);
  });

  test('смена пароля команды выбрасывает и сессию просмотра этого банка', async () => {
    const t = teams[1];
    const cookie = cookieOf(await enter(gameId, t.bankId));
    expect((await overview(get('/api/bank/overview', cookie))).status).toBe(200);
    await resetPassword(post('/x', {}, admin), { params: Promise.resolve({ bankId: t.bankId }) });
    expect((await overview(get('/api/bank/overview', cookie))).status).toBe(401);
  });
});
