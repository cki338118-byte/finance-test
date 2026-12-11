import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { KIND_RU } from '../../src/engine/deals';
import { BN } from '../../src/engine/money';
import { JOURNAL_KINDS, groupOfKind } from '../../src/server/admin-views';
import { signAdminSession } from '../../src/server/auth';
import { closeRuntime } from '../../src/server/runtime';
import { advanceBatch } from '../../src/server/admin';
import { createGame as createBareGame, startGame, triggerEvent } from '../../src/server/service';
import { POST as login } from '../../src/app/api/login/route';
import { POST as createGame } from '../../src/app/api/admin/games/route';
import { GET as getJournal } from '../../src/app/api/admin/games/[gameId]/journal/route';
import { PATCH as patchSettings } from '../../src/app/api/admin/games/[gameId]/settings/route';
import { POST as commit } from '../../src/app/api/bank/commit/route';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const SECRET = 'test-secret-test-secret-test-secret-1234';

describe('журнал: у каждого вида проводки есть русское название и группа', () => {
  const engineDir = join(__dirname, '..', '..', 'src', 'engine');
  const posted = new Set<string>();
  for (const f of readdirSync(engineDir).filter((n) => n.endsWith('.ts'))) {
    const src = readFileSync(join(engineDir, f), 'utf8');
    for (const m of src.matchAll(/postEntry\([^]{0,260}?kind:\s*'([a-z_]+)'/g)) posted.add(m[1]);
  }

  test('сканирование движка нашло известные виды (защита самого теста)', () => {
    expect(posted.size).toBeGreaterThanOrEqual(25);
    expect(posted.has('accrual') && posted.has('open_loan') && posted.has('fine_norm')).toBe(true);
  });

  test.each([...posted].sort())('вид «%s» из движка описан', (kind) => {
    expect(JOURNAL_KINDS[kind], `нет описания для вида проводки ${kind}`).toBeDefined();
    expect(JOURNAL_KINDS[kind].label).toMatch(/^[А-ЯЁ][А-Яа-яЁё0-9 «»,.:()—-]+$/);
  });

  test.each(['deposit_retail', 'deposit_corp', 'current_account', 'interbank_borrow', 'bond_issue', 'repo', 'emergency'])(
    'открытие обязательства «open_%s» описано', (k) => {
      expect(KIND_RU[k as keyof typeof KIND_RU]).toBeDefined();
      expect(JOURNAL_KINDS[`open_${k}`], `нет описания для open_${k}`).toBeDefined();
    });

  test('группы: операции игрока, платежи, штрафы, служебные; неизвестный вид — служебный', () => {
    expect(groupOfKind('open_loan')).toBe('player');
    expect(groupOfKind('buy_bond')).toBe('player');
    expect(groupOfKind('capital_injection')).toBe('player');
    expect(groupOfKind('repay_principal')).toBe('payments');
    expect(groupOfKind('pay_interest')).toBe('payments');
    expect(groupOfKind('fine_norm')).toBe('fines');
    expect(groupOfKind('fine_inspection')).toBe('fines');
    expect(groupOfKind('accrual')).toBe('system');
    expect(groupOfKind('fx_revaluation')).toBe('system');
    expect(groupOfKind('что-то новое')).toBe('system');
  });
});

const req = (url: string, cookie?: string) => new Request(`http://localhost/api/admin/games/x/journal${url}`, { headers: cookie ? { cookie } : {} });
const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0];

interface Row { seq: number; day: number; bankId: string; bankName: string; kind: string; kindLabel: string; memo: string; cash: string | null; amount: string }
interface Page { rows: Row[]; nextBefore: number | null }

maybe('журнал операций (API администратора)', () => {
  let sql: Sql;
  let admin: string;
  let gameId: string;
  let teams: { bankId: string; name: string; password: string }[];
  const cookies: Record<string, string> = {};

  const params = (id = gameId) => ({ params: Promise.resolve({ gameId: id }) });
  const get = (query = '', id = gameId, cookie: string | null = admin) => getJournal(req(query ? `?${query}` : '', cookie ?? undefined), params(id));
  const page = async (query = '', id = gameId): Promise<Page> => {
    const res = await get(query, id);
    expect(res.status, query).toBe(200);
    return res.json();
  };
  /** Все записи, подходящие под фильтр: страницы по 200 строк по курсору, пока не кончатся. */
  const all = async (query = ''): Promise<Row[]> => {
    const rows: Row[] = [];
    let before: number | null = null;
    for (let i = 0; i < 100; i++) {
      const p: Page = await page(`${query}${query ? '&' : ''}limit=200${before === null ? '' : `&before=${before}`}`);
      rows.push(...p.rows);
      if (p.nextBefore === null) return rows;
      before = p.nextBefore;
    }
    throw new Error('журнал не закончился за 100 страниц');
  };
  const alpha = () => teams[0];
  const beta = () => teams[1];
  const player = (name: string, body: unknown) => commit(new Request('http://localhost/x', { method: 'POST', headers: { 'content-type': 'application/json', cookie: cookies[name] }, body: JSON.stringify(body) }));
  const make = (name: string, input: unknown, key: string) => player(name, { input, idempotencyKey: key });

  beforeAll(async () => {
    sql = await freshDb();
    process.env.DATABASE_URL = urlOf(sql);
    process.env.SESSION_SECRET = SECRET;
    admin = `banker_admin=${await signAdminSession(SECRET)}`;
    const made = await (await createGame(new Request('http://localhost/x', { method: 'POST', headers: { 'content-type': 'application/json', cookie: admin }, body: JSON.stringify({ name: 'Игра журнала', totalDays: 30, teams: ['Альфа', 'Бета'] }) }))).json();
    gameId = made.gameId;
    teams = made.teams;
    await startGame(sql, gameId);
    for (const t of teams) cookies[t.name] = cookieOf(await login(new Request('http://localhost/api/login', { method: 'POST', body: JSON.stringify({ team: t.name, password: t.password }) })));
    expect((await make('Альфа', { type: 'raise', instrument: 'deposit_corp', amount: BN(20).toFixed(2), termDays: 7 }, 'key-journal-a1')).status).toBe(200);
    expect((await make('Альфа', { type: 'loan', loanType: 'corporate', borrowerId: 'b02', amount: BN(10).toFixed(2), rate: '0.15', termDays: 30, collateral: 'none', paymentMode: 'at_maturity' }, 'key-journal-a2')).status).toBe(200);
    expect((await make('Бета', { type: 'raise', instrument: 'deposit_retail', amount: BN(5).toFixed(2), termDays: 30 }, 'key-journal-b1')).status).toBe(200);
    // восемь дней: семидневный депозит Альфы возвращён вкладчику вместе с процентами (платежи), каждый день — начисления
    const r = await advanceBatch(sql, gameId, 9, 8);
    expect(r.done).toBe(true);
    // граница достаточности капитала 90% — у любого банка нарушение; проверка регулятора пишет штраф
    expect((await patchSettings(new Request('http://localhost/x', { method: 'PATCH', headers: { 'content-type': 'application/json', cookie: admin }, body: JSON.stringify({ changes: { 'norms.car.limit': '90' } }) }), params())).status).toBe(200);
    await triggerEvent(sql, gameId, { type: 'inspection', bankIds: [alpha().bankId] });
  }, 180_000);
  afterAll(async () => { await closeRuntime(); await closeDb(sql); });

  test('без входа администратора — 401', async () => {
    expect((await get('', gameId, null)).status).toBe(401);
  });

  test('пустая игра (без банков): rows пуст, nextBefore — null', async () => {
    const { gameId: bare } = await createBareGame(sql, { name: 'Пустая' });
    expect(await page('', bare)).toEqual({ rows: [], nextBefore: null });
  });

  test('журнал содержит записи обоих банков по убыванию номера; у строки есть всё нужное по-русски', async () => {
    const rows = await all();
    expect(rows.length).toBeGreaterThan(300); // 8 дней начислений по двум банкам плюс стартовые записи
    expect(new Set(rows.map((r) => r.bankName))).toEqual(new Set(['Альфа', 'Бета']));
    expect(rows.map((r) => r.seq)).toEqual([...rows.map((r) => r.seq)].sort((a, b) => b - a));
    expect(new Set(rows.map((r) => r.seq)).size).toBe(rows.length);
    for (const r of rows) {
      expect(typeof r.seq).toBe('number');
      expect(r.day).toBeGreaterThanOrEqual(0);
      expect(r.kindLabel, r.kind).toMatch(/[А-Яа-я]/);
      expect(r.kindLabel, r.kind).not.toMatch(/[a-z_]{4,}/);
      expect(r.memo).toMatch(/[А-Яа-я]/);
      expect(r.amount).toMatch(/^\d+\.\d{2}$/);
      expect(r.cash === null || /^-?\d+\.\d{2}$/.test(r.cash)).toBe(true);
    }
  });

  test('деньги и сумма: привлечённый депозит — «+20 млрд» в кассу, выданный кредит — «−10 млрд», начисление денег не двигает', async () => {
    const rows = await all(`bankId=${alpha().bankId}`);
    const dep = rows.find((r) => r.kind === 'open_deposit_corp')!;
    expect(dep).toMatchObject({ cash: BN(20).toFixed(2), amount: BN(20).toFixed(2), kindLabel: 'Привлечён депозит предприятий' });
    const loan = rows.find((r) => r.kind === 'open_loan')!;
    expect(loan.cash).toBe(`-${BN(10).toFixed(2)}`);
    expect(loan.kindLabel).toBe('Выдан кредит');
    const accrual = rows.find((r) => r.kind === 'accrual')!;
    expect(accrual.cash).toBeNull();
    expect(Number(accrual.amount)).toBeGreaterThan(0);
  });

  test('фильтр банка показывает только его записи, и ни одной чужой', async () => {
    const mine = await all(`bankId=${beta().bankId}`);
    expect(mine.length).toBeGreaterThan(5);
    expect(mine.every((r) => r.bankId === beta().bankId && r.bankName === 'Бета')).toBe(true);
    const total = await all();
    expect(total.filter((r) => r.bankId === beta().bankId).map((r) => r.seq)).toEqual(mine.map((r) => r.seq));
  });

  test('группа «Операции игроков» — открытие сделок, без начислений и штрафов; «Все» совпадает с отсутствием группы', async () => {
    const rows = await all('group=player');
    const kinds = new Set(rows.map((r) => r.kind));
    expect(kinds.has('open_deposit_corp') && kinds.has('open_loan') && kinds.has('open_deposit_retail')).toBe(true);
    for (const bad of ['accrual', 'opex_accrual', 'opex_payment', 'fine_norm', 'fine_inspection', 'repay_principal', 'pay_interest', 'mark_bond', 'loan_provision']) expect(kinds.has(bad), bad).toBe(false);
    expect((await all('group=all')).map((r) => r.seq)).toEqual((await all()).map((r) => r.seq));
  });

  test('стартовые сделки банка (открывающие остатки) — служебные, а не «Операции игроков»; чужих операций игроков в группе нет', async () => {
    const opening = new Set((await sql`select e.seq::int as seq from banker.entries e join banker.deals d on d.id = e.deal_id
      join banker.banks b on b.id = e.bank_id where b.game_id = ${gameId} and d.meta->>'opening' = 'true'`).map((r) => r.seq as number));
    expect(opening.size).toBeGreaterThan(5); // у каждого стартового банка есть открывающие сделки
    const player = await all('group=player');
    expect(player.filter((r) => opening.has(r.seq)).map((r) => r.memo)).toEqual([]);
    expect(player.map((r) => r.kind).filter((k) => k.startsWith('open_'))).toHaveLength(3); // депозит и кредит «Альфы», депозит «Беты»
    const system = await all('group=system');
    expect(system.filter((r) => opening.has(r.seq) && r.kind.startsWith('open_')).length).toBeGreaterThan(5);
    expect(player.length + system.length + (await all('group=payments')).length + (await all('group=fines')).length).toBe((await all()).length);
  });

  test('группа «Платежи» — возврат основного долга и проценты по календарю', async () => {
    const rows = await all('group=payments');
    expect(rows.length).toBeGreaterThan(0);
    const kinds = new Set(rows.map((r) => r.kind));
    expect(kinds.has('repay_principal')).toBe(true);
    for (const k of kinds) expect(groupOfKind(k), k).toBe('payments');
    const back = rows.find((r) => r.kind === 'repay_principal' && r.bankId === alpha().bankId)!;
    expect(Number(back.cash)).toBeLessThan(0); // депозит возвращён вкладчику — деньги ушли
  });

  test('группа «Штрафы» — только штрафы, и штраф по итогам проверки в ней есть', async () => {
    const rows = await all('group=fines');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => groupOfKind(r.kind) === 'fines')).toBe(true);
    expect(rows.some((r) => r.kind === 'fine_inspection' && r.bankId === alpha().bankId && Number(r.cash) < 0)).toBe(true);
    expect(rows.every((r) => r.bankId === alpha().bankId || r.kind !== 'fine_inspection')).toBe(true);
  });

  test('группа «Служебные» — начисления, резервы, расходы; ничего из других групп', async () => {
    const rows = await all('group=system');
    const kinds = new Set(rows.map((r) => r.kind));
    expect(kinds.has('accrual') && kinds.has('opex_accrual')).toBe(true);
    // служебные виды проводок и стартовые сделки банка (по виду они «открытие сделки», но совершил их не игрок)
    const opening = new Set((await sql`select e.seq::int as seq from banker.entries e join banker.deals d on d.id = e.deal_id
      join banker.banks b on b.id = e.bank_id where b.game_id = ${gameId} and d.meta->>'opening' = 'true'`).map((r) => r.seq as number));
    for (const r of rows) expect(groupOfKind(r.kind) === 'system' || opening.has(r.seq), `${r.kind} #${r.seq}`).toBe(true);
    const sum = (await all('group=player')).length + (await all('group=payments')).length + (await all('group=fines')).length + rows.length;
    expect(sum).toBe((await all()).length); // группы не пересекаются и покрывают всё
  });

  test('диапазон дней: только записи за 2–3-й день, границы включены; «с» позже «по» — отказ', async () => {
    const rows = await all('fromDay=2&toDay=3');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.day >= 2 && r.day <= 3)).toBe(true);
    expect(new Set(rows.map((r) => r.day))).toEqual(new Set([2, 3]));
    expect((await all('fromDay=8')).every((r) => r.day >= 8)).toBe(true);
    expect((await all('toDay=1')).every((r) => r.day <= 1)).toBe(true);
    const bad = await get('fromDay=5&toDay=2');
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.message).toMatch(/[А-Яа-я]/);
  });

  test('поиск по описанию: без учёта регистра, находит только подходящее', async () => {
    const lower = await all('text=депозит');
    expect(lower.length).toBeGreaterThan(0);
    expect(lower.every((r) => r.memo.toLowerCase().includes('депозит'))).toBe(true);
    expect((await all('text=ДЕПОЗИТ')).map((r) => r.seq)).toEqual(lower.map((r) => r.seq));
    expect((await all('text=%D0%94%D0%B5%D0%BF%D0%BE')).length).toBeGreaterThan(0); // «Депо» — начало слова с заглавной буквой
    expect(lower.some((r) => r.kind === 'open_loan')).toBe(false);
    // слово с заглавной буквы в описании («Выдан кредит») находится и строчными, и прописными буквами
    for (const q of ['выдан кредит', 'ВЫДАН КРЕДИТ', 'Выдан Кредит']) {
      const found = await all(`text=${encodeURIComponent(q)}`);
      expect(found.map((r) => r.kind), q).toContain('open_loan');
      expect(found.every((r) => r.memo.toLowerCase().includes('выдан кредит')), q).toBe(true);
    }
    expect(await all('text=нет-такого-слова')).toEqual([]);
    expect((await all(`text=${encodeURIComponent('100%')}`))).toEqual([]); // знак процента — обычный символ, а не шаблон
    expect((await all(`text=${encodeURIComponent('_')}`))).toEqual([]);
    expect((await all(`text=${encodeURIComponent("'; drop table banker.entries; --")}`))).toEqual([]);
    expect((await all('text=')).length).toBe((await all()).length); // пустой поиск — без поиска
  });

  test('курсор: две страницы по 5 строк не пересекаются и вместе дают первые 10; последняя страница — nextBefore null', async () => {
    const first = await page('limit=5');
    expect(first.rows).toHaveLength(5);
    expect(first.nextBefore).toBe(first.rows[4].seq);
    const second = await page(`limit=5&before=${first.nextBefore}`);
    expect(second.rows).toHaveLength(5);
    expect(second.rows.every((r) => r.seq < first.nextBefore!)).toBe(true);
    const ten = await page('limit=10');
    expect([...first.rows, ...second.rows].map((r) => r.seq)).toEqual(ten.rows.map((r) => r.seq));
    expect(ten.nextBefore).toBe(ten.rows[9].seq);
    // обход всей страницами по 40: все записи ровно по одному разу, в конце nextBefore = null
    const seen: number[] = [];
    let before: number | null = null;
    for (let i = 0; i < 50; i++) {
      const p: Page = await page(`limit=40${before === null ? '' : `&before=${before}`}`);
      seen.push(...p.rows.map((r) => r.seq));
      if (p.nextBefore === null) break;
      before = p.nextBefore;
    }
    expect(seen).toEqual((await all()).map((r) => r.seq));
    expect(new Set(seen).size).toBe(seen.length);
    const last = await page(`limit=200&before=${(await all()).at(-1)!.seq + 1}`);
    expect(last.nextBefore).toBeNull(); // страница, на которой записи кончились
    expect(last.rows).toHaveLength(1);
  });

  test('по умолчанию страница — 100 строк (или все, если их меньше), поле limit=1 даёт одну строку', async () => {
    const total = (await all()).length;
    expect((await page()).rows).toHaveLength(Math.min(100, total));
    expect((await page('limit=1')).rows).toHaveLength(1);
  });

  test('отказы: банк другой игры, чужой формат и лишние параметры → 400 по-русски', async () => {
    const other = await (await createGame(new Request('http://localhost/x', { method: 'POST', headers: { 'content-type': 'application/json', cookie: admin }, body: JSON.stringify({ name: 'Чужая', totalDays: 30, teams: ['Омега'] }) }))).json();
    const bad: [string, string][] = [
      ['банк другой игры', `bankId=${other.teams[0].bankId}`], ['банк — не uuid', 'bankId=abc'], ['банк — пустой', 'bankId='],
      ['limit 1000', 'limit=1000'], ['limit 0', 'limit=0'], ['limit — слова', 'limit=много'], ['limit дробный', 'limit=1.5'],
      ['before — слова', 'before=abc'], ['before 0', 'before=0'], ['before отрицательный', 'before=-5'],
      ['день 0', 'fromDay=0'], ['день — слова', 'toDay=x'], ['день слишком большой', 'toDay=100000'],
      ['text из 61 знака', `text=${'я'.repeat(61)}`], ['неизвестная группа', 'group=секретная'], ['лишний параметр', 'sort=asc'],
      ['служебный параметр', '__proto__=1'], ['дважды один параметр', `limit=5&limit=6`],
    ];
    for (const [name, query] of bad) {
      const res = await get(query);
      expect(res.status, name).toBe(400);
      expect((await res.json()).error.message, name).toMatch(/[А-Яа-я]/);
    }
    expect((await get(`text=${'я'.repeat(60)}`)).status).toBe(200);
    expect((await get('limit=200')).status).toBe(200);
    expect((await get('limit=1')).status).toBe(200);
  });

  test('несуществующая и мусорная игра — 404', async () => {
    for (const id of ['00000000-0000-4000-8000-000000000000', 'не-uuid', "x'; --"]) expect((await get('', id)).status, id).toBe(404);
  });
});
