import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BN } from '../../src/engine/money';
import { parseEventInput } from '../../src/server/admin-inputs';
import { describeEvent } from '../../src/server/admin-views';
import { signAdminSession } from '../../src/server/auth';
import { closeRuntime } from '../../src/server/runtime';
import { setPaused, startGame, verifyRoundBalance } from '../../src/server/service';
import { POST as login } from '../../src/app/api/login/route';
import { POST as createGame } from '../../src/app/api/admin/games/route';
import { GET as listEvents, POST as postEvent } from '../../src/app/api/admin/games/[gameId]/events/route';
import { PATCH as patchSettings } from '../../src/app/api/admin/games/[gameId]/settings/route';
import { GET as instruments } from '../../src/app/api/bank/instruments/route';
import { POST as commit } from '../../src/app/api/bank/commit/route';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const SECRET = 'test-secret-test-secret-test-secret-1234';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const known = { bankIds: new Set([A, B]), borrowerIds: new Set(['b01', 'b02']), day: 5 };

describe('разбор события администратора (parseEventInput)', () => {
  const ok = (j: unknown) => {
    const r = parseEventInput(j, known);
    if (!r.ok) throw new Error(`ожидался успех, а отказ: ${r.message}`);
    return r.value;
  };
  const refused = (j: unknown) => {
    const r = parseEventInput(j, known);
    expect(r.ok, JSON.stringify(j)).toBe(false);
    return r.ok ? '' : r.message;
  };

  test('восемь событий переводятся из экранных единиц в единицы движка', () => {
    expect(ok({ type: 'mass_withdrawal', share: '10', bankIds: [A] })).toMatchObject({ type: 'mass_withdrawal', bankIds: [A] });
    expect((ok({ type: 'mass_withdrawal', share: '10', bankIds: [A] }) as { share: { toString(): string } }).share.toString()).toBe('0.1');
    expect(ok({ type: 'borrower_default', borrowerId: 'b01' })).toEqual({ type: 'borrower_default', borrowerId: 'b01' });
    expect(ok({ type: 'crisis', severity: 3 })).toEqual({ type: 'crisis', severity: 3 });
    expect((ok({ type: 'rate_hike', deltaPercent: '-1,5' }) as { deltaRate: { toString(): string } }).deltaRate.toString()).toBe('-0.015');
    expect((ok({ type: 'fx_change', newRate: '12500' }) as { newRate: { toString(): string } }).newRate.toString()).toBe('12500');
    const big = ok({ type: 'big_depositor', bankId: B, amountBn: '20', termDays: 30, ratePercent: '18', expiresDay: 5 }) as { amount: { toString(): string }; rate: { toString(): string } };
    expect(big.amount.toString()).toBe('20000000000');
    expect(big.rate.toString()).toBe('0.18');
    expect(ok({ type: 'early_repayment', borrowerId: 'b02' })).toEqual({ type: 'early_repayment', borrowerId: 'b02' });
    expect(ok({ type: 'early_repayment', borrowerId: 'b02', bankIds: [B] })).toMatchObject({ bankIds: [B] });
    expect(ok({ type: 'inspection', bankIds: [A, B] })).toEqual({ type: 'inspection', bankIds: [A, B] });
  });

  test.each<[string, unknown]>([
    ['доля 0', { type: 'mass_withdrawal', share: '0', bankIds: [A] }],
    ['доля 101', { type: 'mass_withdrawal', share: '101', bankIds: [A] }],
    ['доля — слова', { type: 'mass_withdrawal', share: 'abc', bankIds: [A] }],
    ['доля — число, а не строка', { type: 'mass_withdrawal', share: 10, bankIds: [A] }],
    ['доля с экспонентой', { type: 'mass_withdrawal', share: '1e1', bankIds: [A] }],
    ['банков нет', { type: 'mass_withdrawal', share: '10', bankIds: [] }],
    ['банк не из этой игры', { type: 'mass_withdrawal', share: '10', bankIds: ['33333333-3333-4333-8333-333333333333'] }],
    ['банк указан дважды', { type: 'mass_withdrawal', share: '10', bankIds: [A, A] }],
    ['банки — не массив', { type: 'mass_withdrawal', share: '10', bankIds: A }],
    ['банк — не строка', { type: 'inspection', bankIds: [5] }],
    ['неизвестный заёмщик', { type: 'borrower_default', borrowerId: 'b99' }],
    ['заёмщик — число', { type: 'borrower_default', borrowerId: 1 }],
    ['сила кризиса 4', { type: 'crisis', severity: 4 }],
    ['сила кризиса 0', { type: 'crisis', severity: 0 }],
    ['сила кризиса строкой', { type: 'crisis', severity: '2' }],
    ['сила кризиса дробная', { type: 'crisis', severity: 1.5 }],
    ['изменение ставок 0', { type: 'rate_hike', deltaPercent: '0' }],
    ['изменение ставок +11', { type: 'rate_hike', deltaPercent: '11' }],
    ['изменение ставок −11', { type: 'rate_hike', deltaPercent: '-11' }],
    ['изменение ставок — слова', { type: 'rate_hike', deltaPercent: 'много' }],
    ['курс отрицательный', { type: 'fx_change', newRate: '-5' }],
    ['курс 999', { type: 'fx_change', newRate: '999' }],
    ['курс 1 000 001', { type: 'fx_change', newRate: '1000001' }],
    ['курс — число', { type: 'fx_change', newRate: 12500 }],
    ['вкладчик: сумма 0', { type: 'big_depositor', bankId: A, amountBn: '0', termDays: 30, ratePercent: '18', expiresDay: 5 }],
    ['вкладчик: срок 6 дней', { type: 'big_depositor', bankId: A, amountBn: '5', termDays: 6, ratePercent: '18', expiresDay: 5 }],
    ['вкладчик: срок 61 день', { type: 'big_depositor', bankId: A, amountBn: '5', termDays: 61, ratePercent: '18', expiresDay: 5 }],
    ['вкладчик: ставка 0', { type: 'big_depositor', bankId: A, amountBn: '5', termDays: 30, ratePercent: '0', expiresDay: 5 }],
    ['вкладчик: ставка 100', { type: 'big_depositor', bankId: A, amountBn: '5', termDays: 30, ratePercent: '100', expiresDay: 5 }],
    ['вкладчик: предложение уже истекло (день 4 при текущем 5)', { type: 'big_depositor', bankId: A, amountBn: '5', termDays: 30, ratePercent: '18', expiresDay: 4 }],
    ['вкладчик: чужой банк', { type: 'big_depositor', bankId: 'нет', amountBn: '5', termDays: 30, ratePercent: '18', expiresDay: 5 }],
    ['вкладчик: без банка', { type: 'big_depositor', amountBn: '5', termDays: 30, ratePercent: '18', expiresDay: 5 }],
    ['досрочное погашение: неизвестный банк', { type: 'early_repayment', borrowerId: 'b01', bankIds: ['нет'] }],
    ['досрочное погашение: пустой список банков', { type: 'early_repayment', borrowerId: 'b01', bankIds: [] }],
    ['проверка без банков', { type: 'inspection', bankIds: [] }],
    ['лишнее поле', { type: 'crisis', severity: 1, extra: 1 }],
    ['чужое поле другого события', { type: 'crisis', severity: 1, share: '10' }],
    ['неизвестный тип', { type: 'earthquake' }],
    ['тип не строка', { type: 5 }],
    ['без типа', { severity: 1 }],
    ['массив вместо объекта', [{ type: 'crisis', severity: 1 }]],
    ['null', null],
    ['строка', 'crisis'],
    ['служебный тип', { type: '__proto__' }],
  ])('отказ: %s', (_n, payload) => {
    expect(refused(payload)).toMatch(/[А-Яа-я]/);
  });

  test('значения границ принимаются: доля 1 и 100, ставки ±10, курс 1 000 и 1 000 000, срок 7 и 60, день предложения = текущему', () => {
    for (const share of ['1', '100', '1,5']) expect(parseEventInput({ type: 'mass_withdrawal', share, bankIds: [A] }, known).ok, share).toBe(true);
    for (const d of ['10', '-10', '0,01']) expect(parseEventInput({ type: 'rate_hike', deltaPercent: d }, known).ok, d).toBe(true);
    for (const r of ['1000', '1000000']) expect(parseEventInput({ type: 'fx_change', newRate: r }, known).ok, r).toBe(true);
    for (const t of [7, 60]) expect(parseEventInput({ type: 'big_depositor', bankId: A, amountBn: '0,5', termDays: t, ratePercent: '1', expiresDay: 5 }, known).ok, String(t)).toBe(true);
  });
});

const plain = (s: string) => s.replace(/\u00a0/g, ' ');

describe('описание события для преподавателя (describeEvent)', () => {
  const names = { banks: new Map([[A, 'Альфа'], [B, 'Бета']]), borrowers: new Map([['b01', 'Хлопок-Агро']]) };
  test('русские заголовок и описание с названиями банков и заёмщиков', () => {
    expect(describeEvent('mass_withdrawal', { type: 'mass_withdrawal', share: '0.1', bankIds: [A, B] }, names)).toEqual({
      title: 'Массовое снятие вкладов', description: 'Массовое снятие: 10% вкладов у банков «Альфа», «Бета»',
    });
    expect(describeEvent('mass_withdrawal', { share: '0.25', bankIds: [B] }, names).description).toBe('Массовое снятие: 25% вкладов у банка «Бета»');
    expect(describeEvent('borrower_default', { borrowerId: 'b01' }, names)).toEqual({ title: 'Дефолт заёмщика', description: 'Заёмщик «Хлопок-Агро» перестал платить по кредитам' });
    expect(describeEvent('crisis', { severity: 2 }, names).description).toContain('сила 2 из 3');
    expect(describeEvent('rate_hike', { deltaRate: '0.02' }, names)).toEqual({ title: 'Изменение ставок', description: 'Ставки в экономике выросли на 2% годовых' });
    expect(describeEvent('rate_hike', { deltaRate: '-0.015' }, names).description).toBe('Ставки в экономике снизились на 1,5% годовых');
    expect(plain(describeEvent('fx_change', { newRate: '12500' }, names).description)).toBe('Курс доллара установлен на 12 500 сумов');
    expect(plain(describeEvent('big_depositor', { bankId: A, amount: '20000000000', termDays: 30, rate: '0.18', expiresDay: 7 }, names).description))
      .toBe('Банку «Альфа» предложен вклад 20 млрд сумов на 30 дн. под 18% годовых, предложение действует до дня 7');
    expect(describeEvent('early_repayment', { borrowerId: 'b01' }, names).description).toBe('Заёмщик «Хлопок-Агро» досрочно вернул кредиты всем банкам');
    expect(describeEvent('early_repayment', { borrowerId: 'b01', bankIds: [A] }, names).description).toBe('Заёмщик «Хлопок-Агро» досрочно вернул кредиты банку «Альфа»');
    expect(describeEvent('inspection', { bankIds: [A, B] }, names)).toEqual({ title: 'Проверка регулятора', description: 'Внеплановая проверка регулятора: банки «Альфа», «Бета»' });
  });

  test('неизвестный банк или заёмщик не ломает описание; неизвестный тип и мусорные параметры — безопасный текст', () => {
    expect(describeEvent('inspection', { bankIds: ['x'] }, names).description).toContain('удалённый банк');
    expect(describeEvent('borrower_default', { borrowerId: 'b77' }, names).description).toContain('b77');
    const weird = describeEvent('something_new', { a: 1 }, names);
    expect(weird.title).toMatch(/[А-Яа-я]/);
    expect(describeEvent('rate_hike', null as unknown as Record<string, unknown>, names).description).toMatch(/[А-Яа-я]/);
    expect(describeEvent('mass_withdrawal', { share: 'мусор', bankIds: 5 } as never, names).description).toMatch(/[А-Яа-я]/);
  });
});

const req = (method: string, body?: unknown, cookie?: string) => new Request('http://localhost/x', {
  method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
});
const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0];

maybe('события администратора (API)', () => {
  let sql: Sql;
  let admin: string;
  let gameId: string;
  let teams: { bankId: string; name: string; password: string }[];
  const cookies: Record<string, string> = {};

  const params = (id = gameId) => ({ params: Promise.resolve({ gameId: id }) });
  const fire = (body: unknown, cookie: string | null = admin, id = gameId) => postEvent(req('POST', body, cookie ?? undefined), params(id));
  const events = async (id = gameId) => (await (await listEvents(req('GET', undefined, admin), params(id))).json()).events as { id: string; day: number; type: string; title: string; description: string; auto: boolean; createdAt: string }[];
  const alpha = () => teams[0].bankId;
  const beta = () => teams[1].bankId;
  const gamma = () => teams[2].bankId;
  const game = async () => (await sql`select fx_rate::text as fx, market, status from banker.games where id = ${gameId}`)[0];
  const eventRows = async (id = gameId) => (await sql`select count(*)::int as n from banker.events where game_id = ${id}`)[0].n as number;
  const deposits = async (bankId: string) => (await sql`select coalesce(sum(principal), 0)::text as s from banker.deals
    where bank_id = ${bankId} and status = 'active' and kind in ('deposit_retail', 'deposit_corp', 'current_account')`)[0].s as string;
  /** Различные статусы всех кредитов банка этому заёмщику (у стартового банка уже есть свои кредиты). */
  const loanStatuses = async (bankId: string, borrowerId: string) => (await sql`select distinct status from banker.deals
    where kind = 'loan' and bank_id = ${bankId} and counterparty_id = ${borrowerId} order by status`).map((r) => r.status as string);
  const news = async (bankId: string, kind: string) => (await sql`select text from banker.news where game_id = ${gameId} and bank_id = ${bankId} and kind = ${kind}`).map((r) => r.text as string);
  const player = (name: string, route: typeof commit, body: unknown) => route(new Request('http://localhost/x', { method: 'POST', headers: { 'content-type': 'application/json', cookie: cookies[name] }, body: JSON.stringify(body) }));
  const lend = (name: string, borrowerId: string, key: string) => player(name, commit, {
    input: { type: 'loan', loanType: 'corporate', borrowerId, amount: BN(10).toFixed(2), rate: '0.15', termDays: 30, collateral: 'none', paymentMode: 'at_maturity' }, idempotencyKey: key,
  });

  beforeAll(async () => {
    sql = await freshDb();
    process.env.DATABASE_URL = urlOf(sql);
    process.env.SESSION_SECRET = SECRET;
    admin = `banker_admin=${await signAdminSession(SECRET)}`;
    const made = await (await createGame(req('POST', { name: 'Игра событий', totalDays: 30, teams: ['Альфа', 'Бета', 'Гамма'] }, admin))).json();
    gameId = made.gameId;
    teams = made.teams;
    await startGame(sql, gameId);
    for (const t of teams) cookies[t.name] = cookieOf(await login(new Request('http://localhost/api/login', { method: 'POST', body: JSON.stringify({ team: t.name, password: t.password }) })));
  }, 120_000);
  afterAll(async () => { await closeRuntime(); await closeDb(sql); });

  test('без входа администратора — 401 и на чтение, и на запись; событие не записано', async () => {
    expect((await listEvents(req('GET'), params())).status).toBe(401);
    expect((await fire({ type: 'crisis', severity: 1 }, null)).status).toBe(401);
    expect(await eventRows()).toBe(0);
  });

  test('в начале игры список событий пуст', async () => {
    expect(await events()).toEqual([]);
  });

  test('«Повышение ставок +2%»: сдвиг рынка записан, новость есть у каждого банка и общая; ответ 201 с числом новостей', async () => {
    const res = await fire({ type: 'rate_hike', deltaPercent: '2' });
    expect(res.status).toBe(201);
    expect((await res.json()).newsCount).toBe(4); // по одной у трёх банков и одна общая
    expect(Number((await game()).market.baseShift)).toBeCloseTo(0.02, 10);
    for (const id of [alpha(), beta(), gamma()]) expect((await news(id, 'rate_hike'))[0]).toContain('выросли на 2%');
    expect((await sql`select count(*)::int as n from banker.news where game_id = ${gameId} and bank_id is null and kind = 'event'`)[0].n).toBe(1);
  });

  test('«Изменение курса доллара»: новый курс записан в игру', async () => {
    expect((await fire({ type: 'fx_change', newRate: '12600' })).status).toBe(201);
    expect((await game()).fx).toBe('12600.0000');
  });

  test('«Массовое снятие 10%» для Беты: её вклады уменьшились на десятую часть, у Альфы и Гаммы — без изменений', async () => {
    const before = { a: await deposits(alpha()), b: await deposits(beta()), g: await deposits(gamma()) };
    expect((await fire({ type: 'mass_withdrawal', share: '10', bankIds: [beta()] })).status).toBe(201);
    expect(Number(await deposits(beta()))).toBeCloseTo(Number(before.b) * 0.9, 0);
    expect(await deposits(alpha())).toBe(before.a);
    expect(await deposits(gamma())).toBe(before.g);
    expect((await news(beta(), 'mass_withdrawal'))[0]).toContain('Массовое снятие вкладов');
    expect(await news(alpha(), 'mass_withdrawal')).toEqual([]);
  });

  test('«Крупный вкладчик» для Альфы: предложение видно у неё в «Привлечь деньги», у Беты его нет', async () => {
    const day = (await sql`select current_day from banker.games where id = ${gameId}`)[0].current_day as number;
    const res = await fire({ type: 'big_depositor', bankId: alpha(), amountBn: '20', termDays: 30, ratePercent: '18', expiresDay: day + 2 });
    expect(res.status).toBe(201);
    const view = (name: string) => instruments(new Request('http://localhost/x', { headers: { cookie: cookies[name] } })).then((r) => r.json());
    const mine = await view('Альфа');
    expect(mine.offers).toHaveLength(1);
    expect(mine.offers[0]).toMatchObject({ kind: 'deposit_corp', amount: BN(20).toFixed(2), termDays: 30, rate: '0.18', expiresDay: day + 2 });
    expect((await view('Бета')).offers).toEqual([]);
    expect((await view('Гамма')).offers).toEqual([]);
  });

  test('«Дефолт заёмщика»: кредиты заёмщика у банков становятся «defaulted», его спрос обнуляется; у остальных заёмщиков без изменений', async () => {
    expect((await lend('Альфа', 'b01', 'key-events-loan-a1')).status).toBe(200);
    expect((await lend('Бета', 'b01', 'key-events-loan-b1')).status).toBe(200);
    expect((await lend('Альфа', 'b02', 'key-events-loan-a2')).status).toBe(200);
    expect((await fire({ type: 'borrower_default', borrowerId: 'b01' })).status).toBe(201);
    expect(await loanStatuses(alpha(), 'b01')).toEqual(['defaulted']); // и стартовые кредиты заёмщика, и только что выданный
    expect(await loanStatuses(beta(), 'b01')).toEqual(['defaulted']);
    expect(await loanStatuses(alpha(), 'b02')).toEqual(['active']);
    expect((await sql`select demand_limit::text as d from banker.borrowers where game_id = ${gameId} and id = 'b01'`)[0].d).toBe('0.00');
    expect((await news(alpha(), 'borrower_default'))[0]).toContain('объявил дефолт');
  });

  test('«Досрочное погашение»: только у выбранного банка кредит возвращён, у другого остаётся действующим', async () => {
    expect((await lend('Бета', 'b02', 'key-events-loan-b2')).status).toBe(200);
    expect((await fire({ type: 'early_repayment', borrowerId: 'b02', bankIds: [alpha()] })).status).toBe(201);
    expect(await loanStatuses(alpha(), 'b02')).toEqual(['repaid']);
    expect(await loanStatuses(beta(), 'b02')).toEqual(['active']);
    expect((await news(alpha(), 'early_repayment'))[0]).toContain('досрочно вернул кредит');
    expect((await fire({ type: 'early_repayment', borrowerId: 'b02' })).status).toBe(201);
    expect(await loanStatuses(beta(), 'b02')).toEqual(['repaid']);
  });

  test('«Экономический кризис» силы 2: рынок помечен кризисом, способность привлекать вклады снижена', async () => {
    expect((await fire({ type: 'crisis', severity: 2 })).status).toBe(201);
    const m = (await game()).market;
    expect(m.crisis).toBe(true);
    expect(Number(m.depositCapacityFactor)).toBeCloseTo(0.6, 10);
  });

  test('«Проверка регулятора»: у выбранного банка с нарушением появляются запись и штраф, у остальных — ничего', async () => {
    const set = await patchSettings(req('PATCH', { changes: { 'norms.car.limit': '90' } }, admin), params());
    expect(set.status).toBe(200); // граница достаточности капитала 90% — у любого банка нарушение
    const finesBefore = (await sql`select count(*)::int as n from banker.violations where bank_id = ${gamma()} and reason like 'Внеплановая проверка%'`)[0].n;
    expect((await fire({ type: 'inspection', bankIds: [gamma()] })).status).toBe(201);
    const rows = await sql`select bank_id, norm, fine::text as fine, reason from banker.violations where reason like 'Внеплановая проверка%'`;
    expect(rows.filter((r) => r.bank_id === gamma()).length).toBeGreaterThan(finesBefore);
    expect(rows.every((r) => r.bank_id === gamma())).toBe(true);
    expect(rows.some((r) => r.norm === 'car' && Number(r.fine) > 0)).toBe(true);
    expect((await news(gamma(), 'inspection'))[0]).toContain('Внеплановая проверка регулятора нашла нарушений');
    await patchSettings(req('PATCH', { changes: { 'norms.car.limit': '8' } }, admin), params());
  });

  test('список проведённых: все события, новые сверху, у каждого русские название и описание; «автоматически» — только у случайных', async () => {
    const list = await events();
    expect(list.map((e) => e.type)).toEqual([
      'inspection', 'crisis', 'early_repayment', 'early_repayment', 'borrower_default', 'big_depositor', 'mass_withdrawal', 'fx_change', 'rate_hike',
    ]);
    expect(list.every((e) => e.auto === false && e.day >= 1 && e.title.length > 0 && /[А-Яа-я]/.test(e.description) && !Number.isNaN(Date.parse(e.createdAt)))).toBe(true);
    expect(list.find((e) => e.type === 'mass_withdrawal')!.description).toBe('Массовое снятие: 10% вкладов у банка «Бета»');
    expect(list.find((e) => e.type === 'rate_hike')!.description).toBe('Ставки в экономике выросли на 2% годовых');
    expect(plain(list.find((e) => e.type === 'big_depositor')!.description)).toContain('Банку «Альфа» предложен вклад 20 млрд сумов');
    expect(list.filter((e) => e.type === 'early_repayment').map((e) => e.description).sort()).toEqual([
      'Заёмщик «' + (await sql`select name from banker.borrowers where game_id = ${gameId} and id = 'b02'`)[0].name + '» досрочно вернул кредиты банку «Альфа»',
      'Заёмщик «' + (await sql`select name from banker.borrowers where game_id = ${gameId} and id = 'b02'`)[0].name + '» досрочно вернул кредиты всем банкам',
    ].sort());
    const rawText = JSON.stringify(list);
    expect(rawText).not.toMatch(/mass_withdrawal"?\s*:\s*\{|undefined|NaN|\[object/);
    await sql`insert into banker.events (game_id, day, type, params) values (${gameId}, 2, 'borrower_default', ${sql.json({ type: 'borrower_default', borrowerId: 'b03', auto: true })})`;
    const again = await events();
    expect(again.find((e) => e.auto)).toMatchObject({ type: 'borrower_default', auto: true });
    expect(again.filter((e) => e.auto)).toHaveLength(1);
    await sql`delete from banker.events where game_id = ${gameId} and (params->>'auto') = 'true'`;
  });

  test('два одинаковых запроса подряд применяются дважды: событие — действие преподавателя, а не идемпотентная операция', async () => {
    const shift = async () => Number((await game()).market.baseShift);
    const n = await eventRows();
    const s0 = await shift();
    expect((await fire({ type: 'rate_hike', deltaPercent: '1' })).status).toBe(201);
    expect((await fire({ type: 'rate_hike', deltaPercent: '1' })).status).toBe(201);
    expect(await eventRows()).toBe(n + 2);
    expect(await shift()).toBeCloseTo(s0 + 0.02, 10);
  });

  test('отказ по входным данным (400): ничего не изменилось — ни события, ни курс, ни рынок, ни новости', async () => {
    const snapshot = async () => JSON.stringify([await eventRows(), await game(), (await sql`select count(*)::int as n from banker.news where game_id = ${gameId}`)[0].n]);
    const before = await snapshot();
    const day = (await sql`select current_day from banker.games where id = ${gameId}`)[0].current_day as number;
    const other = await (await createGame(req('POST', { name: 'Чужая игра', totalDays: 30, teams: ['Омега'] }, admin))).json();
    const bad: [string, unknown][] = [
      ['доля 0', { type: 'mass_withdrawal', share: '0', bankIds: [alpha()] }],
      ['доля 101', { type: 'mass_withdrawal', share: '101', bankIds: [alpha()] }],
      ['доля «abc»', { type: 'mass_withdrawal', share: 'abc', bankIds: [alpha()] }],
      ['не выбрано ни одного банка', { type: 'inspection', bankIds: [] }],
      ['банк другой игры', { type: 'mass_withdrawal', share: '10', bankIds: [other.teams[0].bankId] }],
      ['неизвестный заёмщик', { type: 'borrower_default', borrowerId: 'b99' }],
      ['сила кризиса 4', { type: 'crisis', severity: 4 }],
      ['курс −5', { type: 'fx_change', newRate: '-5' }],
      ['сумма вкладчика 0', { type: 'big_depositor', bankId: alpha(), amountBn: '0', termDays: 30, ratePercent: '18', expiresDay: day }],
      ['предложение вкладчика уже истекло', { type: 'big_depositor', bankId: alpha(), amountBn: '5', termDays: 30, ratePercent: '18', expiresDay: day - 1 }],
      ['лишнее поле', { type: 'crisis', severity: 1, extra: true }],
      ['массив вместо объекта', [{ type: 'crisis', severity: 1 }]],
      ['неизвестный тип', { type: 'meteor' }],
    ];
    for (const [name, body] of bad) {
      const res = await fire(body);
      expect(res.status, name).toBe(400);
      expect((await res.json()).error.message, name).toMatch(/[А-Яа-я]/);
    }
    expect((await fire('{{')).status).toBe(400);
    expect((await fire({ type: 'rate_hike', deltaPercent: '9'.repeat(10_000) })).status).toBe(413);
    expect(await snapshot()).toBe(before);
  });

  test('баланс сходится у всех банков после всех событий', async () => {
    const report = await verifyRoundBalance(sql, gameId);
    expect(report.banks).toHaveLength(3);
    for (const b of report.banks) {
      expect(b.diff.isZero(), b.name).toBe(true);
      expect(b.subledgerDiffs, b.name).toEqual([]);
    }
  });

  test('игра на паузе: событие разрешено; в черновике и в завершённой игре — 409 с понятным текстом, ничего не записано', async () => {
    await setPaused(sql, gameId, true);
    expect((await fire({ type: 'crisis', severity: 1 })).status).toBe(201);
    await setPaused(sql, gameId, false);

    const draft = await (await createGame(req('POST', { name: 'Черновик', totalDays: 30, teams: ['Дельта'] }, admin))).json();
    const res = await fire({ type: 'rate_hike', deltaPercent: '1' }, admin, draft.gameId);
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe('Игра ещё не начата: нажмите «Начать игру», и события станут доступны.');
    const garbage = await fire({ type: 'meteor' }, admin, draft.gameId); // в черновике отказ про состояние игры важнее, чем про содержание запроса
    expect(garbage.status).toBe(409);
    expect(await eventRows(draft.gameId)).toBe(0);
    expect((await listEvents(req('GET', undefined, admin), params(draft.gameId))).status).toBe(200);

    await sql`update banker.games set status = 'finished' where id = ${gameId}`;
    const done = await fire({ type: 'rate_hike', deltaPercent: '1' });
    expect(done.status).toBe(409);
    expect((await done.json()).error.message).toBe('Игра завершена: события больше недоступны.');
    expect((await events()).length).toBeGreaterThan(0); // история завершённой игры остаётся доступной
  });

  test('несуществующая и мусорная игра — 404', async () => {
    for (const id of ['00000000-0000-4000-8000-000000000000', 'не-uuid', "x'; drop table banker.games; --"]) {
      expect((await fire({ type: 'crisis', severity: 1 }, admin, id)).status, id).toBe(404);
      expect((await listEvents(req('GET', undefined, admin), params(id))).status, id).toBe(404);
    }
  });
});
