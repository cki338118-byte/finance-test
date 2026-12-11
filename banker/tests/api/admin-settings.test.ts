import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BN } from '../../src/engine/money';
import { signAdminSession } from '../../src/server/auth';
import { closeRuntime } from '../../src/server/runtime';
import { setPaused, startGame } from '../../src/server/service';
import { POST as login } from '../../src/app/api/login/route';
import { POST as createGame } from '../../src/app/api/admin/games/route';
import { GET as getSettings, PATCH as patchSettings } from '../../src/app/api/admin/games/[gameId]/settings/route';
import { PATCH as patchBorrower } from '../../src/app/api/admin/games/[gameId]/borrowers/[borrowerId]/route';
import { GET as instruments } from '../../src/app/api/bank/instruments/route';
import { GET as loanOptions } from '../../src/app/api/bank/loan-options/route';
import { POST as preview } from '../../src/app/api/bank/preview/route';
import { POST as commit } from '../../src/app/api/bank/commit/route';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const SECRET = 'test-secret-test-secret-test-secret-1234';
const req = (method: string, body?: unknown, cookie?: string) => new Request('http://localhost/x', {
  method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
});
const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0];

maybe('настройки игры и профили заёмщиков (API администратора)', () => {
  let sql: Sql;
  let admin: string;
  let gameId: string;
  let alpha: { bankId: string; cookie: string };

  const params = (extra: Record<string, string> = {}) => ({ params: Promise.resolve({ gameId, ...extra }) });
  const settings = async () => (await (await getSettings(req('GET', undefined, admin), params())).json());
  const change = (changes: unknown, cookie: string | null = admin) => patchSettings(req('PATCH', { changes }, cookie ?? undefined), params());
  const borrower = (id: string, body: unknown, cookie: string | null = admin) => patchBorrower(req('PATCH', body, cookie ?? undefined), params({ borrowerId: id }));
  const config = async () => (await sql`select config from banker.games where id = ${gameId}`)[0].config;
  const logCount = async () => (await sql`select count(*)::int as n from banker.settings_log where game_id = ${gameId}`)[0].n as number;
  const player = (path: string, body: unknown, route: typeof preview) => route(new Request(`http://localhost${path}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: alpha.cookie }, body: JSON.stringify(body) }));
  const repo = (days = 7) => ({ type: 'repo', amount: BN(10).toFixed(2), termDays: days });

  beforeAll(async () => {
    sql = await freshDb();
    process.env.DATABASE_URL = urlOf(sql);
    process.env.SESSION_SECRET = SECRET;
    admin = `banker_admin=${await signAdminSession(SECRET)}`;
    const made = await (await createGame(new Request('http://localhost/x', { method: 'POST', headers: { 'content-type': 'application/json', cookie: admin }, body: JSON.stringify({ name: 'Игра', totalDays: 30, teams: ['Альфа', 'Бета'] }) }))).json();
    gameId = made.gameId;
    await startGame(sql, gameId);
    const enter = await login(new Request('http://localhost/api/login', { method: 'POST', body: JSON.stringify({ team: 'Альфа', password: made.teams[0].password }) }));
    alpha = { bankId: made.teams[0].bankId, cookie: cookieOf(enter) };
  }, 120_000);
  afterAll(async () => { await closeRuntime(); await closeDb(sql); });

  test('без входа администратора — 401', async () => {
    expect((await getSettings(req('GET'), params())).status).toBe(401);
    expect((await change({ 'rates.repo': '16' }, null)).status).toBe(401);
    expect((await borrower('b01', { rating: 'B' }, null)).status).toBe(401);
  });

  test('чтение: весь каталог с текущими значениями, 20 заёмщиков, параметры игры, курс и пустой журнал', async () => {
    const page = await settings();
    expect(page.settings.length).toBeGreaterThanOrEqual(60);
    expect(page.settings.find((s: { path: string }) => s.path === 'rates.repo')).toMatchObject({ value: '15', defaultValue: '15', changed: false, unit: 'percent', section: 'Ставки' });
    expect(page.borrowers).toHaveLength(20);
    expect(page.borrowers.find((b: { id: string }) => b.id === 'b01')).toMatchObject({ rating: 'A', demandLimit: '600', maxRatePercent: '19', name: expect.any(String) });
    expect(page.options).toEqual({ randomDefaults: false, autoInspection: true, showRating: true, depositInsurance: false });
    expect(page.fxRate).toBe('12000');
    expect(page.log).toEqual([]);
  });

  test('сохранение: в игре только изменение, в журнале — день, автор и «было → стало»; пустое изменение журнал не пишет', async () => {
    const res = await change({ 'rates.repo': '16,5' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.applied).toEqual([{ path: 'rates.repo', label: expect.stringContaining('РЕПО'), from: '15', to: '16,5' }]);
    expect(await config()).toEqual({ rates: { repo: '0.165' } });
    const [row] = await sql`select day, changes from banker.settings_log where game_id = ${gameId} order by id desc limit 1`;
    expect(row.day).toBe(1);
    expect(row.changes).toMatchObject({ author: 'admin', items: [{ path: 'rates.repo', from: '15', to: '16,5' }] });
    const page = await settings();
    expect(page.settings.find((s: { path: string }) => s.path === 'rates.repo')).toMatchObject({ value: '16,5', changed: true });
    expect(page.log[0]).toMatchObject({ day: 1, author: 'admin', items: [{ path: 'rates.repo', to: '16,5' }] });
    const logs = await logCount();
    expect((await (await change({ 'rates.repo': '16,5' })).json()).applied).toEqual([]);
    expect(await logCount()).toBe(logs);
  });

  test('действует только на новые операции: прежняя сделка РЕПО сохраняет старую ставку, новый предпросмотр — новую', async () => {
    await change({ 'rates.repo': '15' });
    const before = await (await player('/api/bank/preview', { input: repo() }, preview)).json();
    expect(before.terms.rate).toBe('0.15');
    const done = await player('/api/bank/commit', { input: repo(), idempotencyKey: 'key-settings-repo-1' }, commit);
    expect(done.status).toBe(200);
    await change({ 'rates.repo': '17' });
    const after = await (await player('/api/bank/preview', { input: repo() }, preview)).json();
    expect(after.terms.rate).toBe('0.17');
    const [deal] = await sql`select rate::text from banker.deals where bank_id = ${alpha.bankId} and kind = 'repo' and status = 'active'`;
    expect(Number(deal.rate)).toBeCloseTo(0.15, 8);
  });

  test('всё или ничего: одно неверное поле отменяет весь пакет, названо именно оно, ничего не записано', async () => {
    const cfg = await config();
    const logs = await logCount();
    const res = await change({ 'rates.repo': '16', 'rates.fxDeposit': 'абв', 'norms.car.limit': '13' });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.errors.map((e: { path: string }) => e.path)).toEqual(['rates.fxDeposit']);
    expect(body.errors[0].message).toMatch(/[А-Яа-я]/);
    expect(body.error.code).toBe('bad_settings');
    expect(await config()).toEqual(cfg);
    expect(await logCount()).toBe(logs);
  });

  const hostile: [string, unknown][] = [
    ['неизвестный параметр', { 'rates.nothing': '5' }], ['служебное имя', JSON.parse('{"__proto__": "5"}')], ['constructor', { constructor: '5' }],
    ['минус', { 'rates.repo': '-5' }], ['100 %', { 'rates.repo': '100' }], ['экспонента', { 'rates.repo': '1e9' }],
    ['слишком длинное значение', { 'rates.repo': '9'.repeat(500) }], ['не строка', { 'rates.repo': 15 }], ['null', { 'rates.repo': null }],
    ['вложенный объект', { 'rates.repo': { a: 1 } }], ['минимальный срок больше максимального', { 'limits.terms.repo.min': '90' }],
  ];
  test.each(hostile)('вредное значение: %s → 400, настройки не изменились', async (_n, changes) => {
    const cfg = await config();
    const logs = await logCount();
    const res = await change(changes);
    expect(res.status).toBe(400);
    expect(await config()).toEqual(cfg);
    expect(await logCount()).toBe(logs);
  });

  test('огромное тело (10 000 знаков) отвергается до разбора — 413, настройки не изменились', async () => {
    const cfg = await config();
    const res = await change({ 'rates.repo': '9'.repeat(10_000) });
    expect(res.status).toBe(413);
    expect(await config()).toEqual(cfg);
  });

  test.each([['не JSON', '{{'], ['массив', []], ['пустой объект', {}], ['changes — массив', { changes: ['x'] }], ['лишнее поле', { changes: {}, extra: 1 }], ['пустые изменения', { changes: {} }]])(
    'неверная форма запроса: %s → 400', async (_n, payload) => {
      const res = await patchSettings(req('PATCH', payload, admin), params());
      expect(res.status).toBe(400);
    });

  test('лимит привлечения виден игроку в «Привлечь деньги»', async () => {
    await change({ 'limits.dailyRaise.deposit_retail': '100' });
    const body = await (await instruments(new Request('http://localhost/x', { headers: { cookie: alpha.cookie } }))).json();
    expect(body.instruments.find((i: { key: string }) => i.key === 'deposit_retail').limitLeft).toBe(BN(100).toFixed(2));
  });

  test('режим «запрещено» для крупного риска: игрок получает отказ с понятным текстом', async () => {
    await change({ 'norms.largeExposure.mode': 'forbid' });
    const input = { type: 'loan', loanType: 'corporate', borrowerId: 'b01', amount: BN(100).toFixed(2), rate: '0.15', termDays: 30, collateral: 'none', paymentMode: 'at_maturity' };
    const res = await (await player('/api/bank/preview', { input }, preview)).json();
    expect(res.ok).toBe(false);
    expect(res.blockers[0].message).toContain('администратор запретил');
    await change({ 'norms.largeExposure.mode': 'allow' });
  });

  test('профиль заёмщика: рейтинг, спрос и ставка видны игроку; в журнале запись по каждому полю', async () => {
    const logs = await logCount();
    const res = await borrower('b01', { rating: 'C', demandLimitBn: '50', maxRatePercent: '25' });
    expect(res.status).toBe(200);
    const loans = () => loanOptions(new Request('http://localhost/x', { headers: { cookie: alpha.cookie } })).then((r) => r.json());
    const b01 = async () => (await loans()).borrowers.find((b: { id: string }) => b.id === 'b01');
    expect(await b01()).toMatchObject({ rating: 'C', maxRate: '0.25', demandLeft: '0.00' }); // 50 млрд меньше уже выданного банками — остаток спроса нулевой
    const [{ used }] = await sql`select coalesce(sum(d.principal), 0)::text as used from banker.deals d join banker.banks b on b.id = d.bank_id
      where b.game_id = ${gameId} and d.kind = 'loan' and d.status = 'active' and d.counterparty_id = 'b01'`;
    expect(Number(used)).toBeGreaterThan(BN(50).toNumber());
    expect((await borrower('b01', { demandLimitBn: '10000' })).status).toBe(200);
    expect((await b01()).demandLeft).toBe(BN(10000).minus(used).toFixed(2));
    expect((await borrower('b01', { demandLimitBn: '50' })).status).toBe(200);
    expect(await logCount()).toBe(logs + 3); // пакет профиля и две правки спроса
    const [row] = await sql`select changes from banker.settings_log where game_id = ${gameId} order by id asc offset ${logs} limit 1`;
    expect(row.changes.items.map((i: { path: string }) => i.path)).toEqual(['borrower.b01.rating', 'borrower.b01.demandLimit', 'borrower.b01.maxRate']);
    expect(row.changes.items[0]).toMatchObject({ from: 'A', to: 'C' });
    expect((await settings()).borrowers.find((b: { id: string }) => b.id === 'b01')).toMatchObject({ rating: 'C', demandLimit: '50', maxRatePercent: '25' });
  });

  test.each([
    ['рейтинг не из A–D', { rating: 'E' }], ['спрос отрицательный', { demandLimitBn: '-1' }], ['спрос слишком большой', { demandLimitBn: '10001' }],
    ['ставка 0', { maxRatePercent: '0' }], ['ставка 100', { maxRatePercent: '100' }], ['ставка не число', { maxRatePercent: 'abc' }],
    ['пусто', {}], ['лишнее поле', { rating: 'A', name: 'Х' }], ['число вместо строки', { demandLimitBn: 5 }],
  ])('профиль заёмщика: %s → 400', async (_n, payload) => {
    const res = await borrower('b02', payload);
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/[А-Яа-я]/);
  });

  test('неизвестный заёмщик и мусорный адрес — 404', async () => {
    for (const id of ['b99', 'не-такой', "x'; --"]) expect((await borrower(id, { rating: 'B' })).status, id).toBe(404);
    expect((await patchSettings(req('PATCH', { changes: { 'rates.repo': '15' } }, admin), { params: Promise.resolve({ gameId: 'не-uuid' }) })).status).toBe(404);
  });

  test('игра завершена: правки отвергаются (409), на паузе — разрешены', async () => {
    await setPaused(sql, gameId, true);
    expect((await change({ 'rates.repo': '15' })).status).toBe(200);
    await sql`update banker.games set status = 'finished' where id = ${gameId}`;
    const res = await change({ 'rates.repo': '16' });
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe('Игра завершена: настройки менять нельзя.');
    expect((await borrower('b02', { rating: 'B' })).status).toBe(409);
  });
});
