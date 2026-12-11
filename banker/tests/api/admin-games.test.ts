import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { signAdminSession } from '../../src/server/auth';
import { closeRuntime } from '../../src/server/runtime';
import { createGameWithTeams } from '../../src/server/admin';
import { startGame, verifyRoundBalance } from '../../src/server/service';
import { POST as login } from '../../src/app/api/login/route';
import { GET as listGames, POST as createGame } from '../../src/app/api/admin/games/route';
import { POST as addTeam } from '../../src/app/api/admin/games/[gameId]/teams/route';
import { POST as resetPassword } from '../../src/app/api/admin/banks/[bankId]/password/route';
import { GET as overview } from '../../src/app/api/bank/overview/route';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const SECRET = 'test-secret-test-secret-test-secret-1234';
const post = (path: string, body: unknown, cookie?: string) => new Request(`http://localhost${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: typeof body === 'string' ? body : JSON.stringify(body),
});
const get = (path: string, cookie?: string) => new Request(`http://localhost${path}`, { headers: cookie ? { cookie } : {} });
const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0];

maybe('игры, команды и пароли (API администратора)', () => {
  let sql: Sql;
  let admin: string;

  const create = async (body: unknown) => createGame(post('/api/admin/games', body, admin));
  const makeGame = async (teams = ['Альфа', 'Бета', 'Гамма'], name = 'Занятие', totalDays = 30) => {
    const res = await create({ name, totalDays, teams });
    expect(res.status).toBe(201);
    return (await res.json()) as { gameId: string; teams: { bankId: string; name: string; password: string }[] };
  };
  const team = (name: string, password: string) => login(post('/api/login', { team: name, password }));

  beforeAll(async () => {
    sql = await freshDb();
    process.env.DATABASE_URL = urlOf(sql);
    process.env.SESSION_SECRET = SECRET;
    admin = `banker_admin=${await signAdminSession(SECRET)}`;
  }, 120_000);
  afterAll(async () => { await closeRuntime(); await closeDb(sql); });

  test('все маршруты требуют входа администратора', async () => {
    expect((await listGames(get('/api/admin/games'))).status).toBe(401);
    expect((await createGame(post('/api/admin/games', { name: 'x', totalDays: 30, teams: ['а'] }))).status).toBe(401);
    expect((await addTeam(post('/x', { name: 'а' }), params({ gameId: 'g' }))).status).toBe(401);
    expect((await resetPassword(post('/x', {}), params({ bankId: 'b' }))).status).toBe(401);
  });

  test('создание игры с тремя командами: черновик, у каждой стартовый банк, пароли разные, вход с выданным паролем работает, баланс сходится', async () => {
    const { gameId, teams } = await makeGame();
    expect(teams.map((t) => t.name)).toEqual(['Альфа', 'Бета', 'Гамма']);
    expect(new Set(teams.map((t) => t.password)).size).toBe(3);
    for (const t of teams) expect(t.password).toMatch(/^[abcdefghjkmnpqrstuvwxyz23456789]{6}$/);
    const [g] = await sql`select status, total_days, current_day from banker.games where id = ${gameId}`;
    expect(g).toMatchObject({ status: 'draft', total_days: 30, current_day: 1 });
    expect((await sql`select count(*)::int as n from banker.banks where game_id = ${gameId}`)[0].n).toBe(3);
    expect((await sql`select count(*)::int as n from banker.deals where bank_id = ${teams[0].bankId}`)[0].n).toBeGreaterThan(10);
    await startGame(sql, gameId);
    const entered = await team('Альфа', teams[0].password);
    expect(entered.status).toBe(200);
    expect((await overview(get('/api/bank/overview', cookieOf(entered)))).status).toBe(200);
    expect((await team('Альфа', teams[1].password)).status).toBe(401);
    expect((await verifyRoundBalance(sql, gameId)).ok).toBe(true);
  });

  test('пароли нигде не лежат открытым текстом: ни в одном текстовом столбце базы', async () => {
    const { teams } = await makeGame(['Столбцы-1', 'Столбцы-2']);
    const cols = await sql`select table_name, column_name from information_schema.columns
      where table_schema = 'banker' and data_type in ('text', 'character varying', 'jsonb', 'json')`;
    for (const t of teams) {
      for (const c of cols) {
        const [r] = await sql.unsafe(`select count(*)::int as n from banker."${c.table_name}" where "${c.column_name}"::text like $1`, [`%${t.password}%`]);
        expect(r.n, `${c.table_name}.${c.column_name} содержит пароль`).toBe(0);
      }
    }
    expect((await sql`select password_hash from banker.banks where id = ${teams[0].bankId}`)[0].password_hash).toMatch(/^scrypt\$/);
  });

  const bad: [string, unknown][] = [
    ['не JSON', '{{'], ['массив', []], ['пустой объект', {}],
    ['нет команд', { name: 'Игра', totalDays: 30, teams: [] }],
    ['41 команда', { name: 'Игра', totalDays: 30, teams: Array.from({ length: 41 }, (_, i) => `К${i}`) }],
    ['повтор названий', { name: 'Игра', totalDays: 30, teams: ['Альфа', 'Бета', 'Альфа'] }],
    ['повтор без учёта регистра', { name: 'Игра', totalDays: 30, teams: ['Альфа', ' альфа '] }],
    ['пустое название команды', { name: 'Игра', totalDays: 30, teams: ['Альфа', '  '] }],
    ['слишком длинное название команды', { name: 'Игра', totalDays: 30, teams: ['я'.repeat(41)] }],
    ['команда не строка', { name: 'Игра', totalDays: 30, teams: [5] }],
    ['4 дня', { name: 'Игра', totalDays: 4, teams: ['А'] }],
    ['121 день', { name: 'Игра', totalDays: 121, teams: ['А'] }],
    ['дни строкой', { name: 'Игра', totalDays: '30', teams: ['А'] }],
    ['дни дробью', { name: 'Игра', totalDays: 30.5, teams: ['А'] }],
    ['пустое название игры', { name: ' ', totalDays: 30, teams: ['А'] }],
    ['слишком длинное название игры', { name: 'я'.repeat(81), totalDays: 30, teams: ['А'] }],
    ['лишнее поле', { name: 'Игра', totalDays: 30, teams: ['А'], status: 'running' }],
  ];
  test.each(bad)('создание игры: %s → 400 с русским текстом, игра не создана', async (_n, payload) => {
    const before = (await sql`select count(*)::int as n from banker.games`)[0].n;
    const res = await create(payload);
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/[А-Яа-я]/);
    expect((await sql`select count(*)::int as n from banker.games`)[0].n).toBe(before);
  });

  test('добавление команды: в черновике можно (получает стартовый банк и пароль), повтор названия — 409, в идущей игре — 409', async () => {
    const { gameId } = await makeGame(['Первая']);
    const ok = await addTeam(post('/x', { name: ' Вторая ' }, admin), params({ gameId }));
    expect(ok.status).toBe(201);
    const added = await ok.json();
    expect(added.name).toBe('Вторая');
    expect((await sql`select count(*)::int as n from banker.deals where bank_id = ${added.bankId}`)[0].n).toBeGreaterThan(10);
    const dup = await addTeam(post('/x', { name: 'вторая' }, admin), params({ gameId }));
    expect(dup.status).toBe(409);
    expect((await dup.json()).error.message).toContain('уже есть');
    expect((await addTeam(post('/x', { name: '' }, admin), params({ gameId }))).status).toBe(400);
    expect((await addTeam(post('/x', { name: 'Х', extra: 1 }, admin), params({ gameId }))).status).toBe(400);
    await startGame(sql, gameId);
    const late = await addTeam(post('/x', { name: 'Третья' }, admin), params({ gameId }));
    expect(late.status).toBe(409);
    expect((await late.json()).error.message).toBe('Команды можно добавлять только до начала игры.');
  });

  test('смена пароля: новый работает, старый нет, прежняя cookie команды недействительна, чужие команды не затронуты', async () => {
    const { gameId, teams } = await makeGame(['Смена-1', 'Смена-2']);
    await startGame(sql, gameId);
    const [a, b] = teams;
    const oldCookie = cookieOf(await team(a.name, a.password));
    const otherCookie = cookieOf(await team(b.name, b.password));
    const res = await resetPassword(post('/x', {}, admin), params({ bankId: a.bankId }));
    expect(res.status).toBe(200);
    const { password } = await res.json();
    expect(password).toMatch(/^[abcdefghjkmnpqrstuvwxyz23456789]{6}$/);
    expect(password).not.toBe(a.password);
    expect((await team(a.name, a.password)).status).toBe(401);
    const fresh = await team(a.name, password);
    expect(fresh.status).toBe(200);
    expect((await overview(get('/api/bank/overview', cookieOf(fresh)))).status).toBe(200);
    expect((await overview(get('/api/bank/overview', oldCookie))).status).toBe(401);
    expect((await overview(get('/api/bank/overview', otherCookie))).status).toBe(200);
    expect((await team(b.name, b.password)).status).toBe(200);
  });

  test('если создание команд оборвалось на середине, недосозданная игра удаляется целиком', async () => {
    const games = (await sql`select count(*)::int as n from banker.games`)[0].n;
    const banks = (await sql`select count(*)::int as n from banker.banks`)[0].n;
    // название с нулевым символом разбор ввода отвергает, а база не принимает: так имитируется сбой на второй команде
    await expect(createGameWithTeams(sql, { name: 'Сломанная', totalDays: 30, teams: ['Хорошая', 'Плохая\u0000'] })).rejects.toBeTruthy();
    expect((await sql`select count(*)::int as n from banker.games`)[0].n).toBe(games);
    expect((await sql`select count(*)::int as n from banker.banks`)[0].n).toBe(banks);
  });

  test('неизвестная команда и мусорный адрес — 404', async () => {
    for (const id of ['00000000-0000-4000-8000-000000000000', 'не-uuid', "x'; drop table banker.banks; --"]) {
      const res = await resetPassword(post('/x', {}, admin), params({ bankId: id }));
      expect(res.status, id).toBe(404);
      expect((await res.json()).error.message).toMatch(/[А-Яа-я]/);
      expect((await addTeam(post('/x', { name: 'Х' }, admin), params({ gameId: id }))).status, id).toBe(404);
    }
    expect((await sql`select count(*)::int as n from banker.banks`)[0].n).toBeGreaterThan(0);
  });

  test('список игр: свежие сверху, число команд и статус; у новой игры пустой список невозможен', async () => {
    const { gameId } = await makeGame(['Список-1', 'Список-2'], 'Последняя игра', 12);
    const body = await (await listGames(get('/api/admin/games', admin))).json();
    expect(body.games[0]).toMatchObject({ id: gameId, name: 'Последняя игра', status: 'draft', day: 1, totalDays: 12, teams: 2, lessonEnd: null });
    expect(typeof body.games[0].createdAt).toBe('string');
    const times = body.games.map((g: { createdAt: string }) => Date.parse(g.createdAt));
    expect([...times].sort((x, y) => y - x)).toEqual(times);
  });
});
