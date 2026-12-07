import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { balanceOf } from '../../src/engine/ledger';
import { loadBank } from '../../src/server/persistence';
import { DEMO_TEAMS, createDemoGame } from '../../src/server/demo';
import { closeDb, freshDb, TEST_DATABASE_URL, type Sql } from './setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

maybe('демо-игра: пять банков играют сами', () => {
  let sql: Sql;
  let demo: Awaited<ReturnType<typeof createDemoGame>>;
  let tookMs = 0;
  const idOf = (key: string) => demo.teams.find((t) => t.name === DEMO_TEAMS.find((d) => d.key === key)!.name)!.bankId;
  const deals = async (key: string, where: string) => (await sql.unsafe(
    `select kind, status, counterparty_id, principal::text as principal from banker.deals where bank_id = '${idOf(key)}' and (meta->>'opening') is null ${where}`)) as unknown as { kind: string; status: string; counterparty_id: string | null; principal: string }[];
  const violations = async (key: string) => (await sql`select count(*)::int as n from banker.violations where bank_id = ${idOf(key)}`)[0].n as number;

  beforeAll(async () => {
    sql = await freshDb();
    const t0 = Date.now();
    demo = await createDemoGame(sql);
    tookMs = Date.now() - t0;
  }, 180_000);
  afterAll(async () => { await closeDb(sql); });

  test('пять банков с названиями и описаниями стратегий, у каждого свой пароль; игра идёт, сейчас 12-й день', async () => {
    expect(demo.teams.map((t) => t.name)).toEqual(['Осторожный', 'Кредитный', 'Межбанковский', 'Рисковый', 'Сбалансированный']);
    expect(demo.teams.every((t) => t.style.length > 20 && t.password.length >= 6)).toBe(true);
    expect(new Set(demo.teams.map((t) => t.password)).size).toBe(5);
    expect(demo.stoppedAtDay).toBe(12);
    const [g] = await sql`select status, current_day, total_days, name, options from banker.games where id = ${demo.gameId}`;
    expect(g).toMatchObject({ status: 'running', current_day: 12, total_days: 30, name: 'Демо-игра' });
    expect(g.options.autoInspection).toBe(false);
    expect((await sql`select count(*)::int as n from banker.day_closings where game_id = ${demo.gameId}`)[0].n).toBe(11);
  });

  test('сценарий не рассинхронизирован с правилами: ни одно действие не отклонено, баланс сходится', async () => {
    expect(demo.skipped).toEqual([]);
    const { verifyRoundBalance } = await import('../../src/server/service');
    const report = await verifyRoundBalance(sql, demo.gameId);
    expect(report.ok).toBe(true);
    expect(report.banks).toHaveLength(5);
  });

  test('создание занимает меньше 30 секунд (лимит функции на хостинге — 300)', () => {
    expect(tookMs).toBeLessThan(30_000);
  });

  test('«Осторожный»: без нарушений и аварийных кредитов, кредиты только надёжным заёмщикам, есть вклады и облигации', async () => {
    expect(await violations('careful')).toBe(0);
    expect((await deals('careful', `and kind = 'emergency'`)).length).toBe(0);
    const loans = await deals('careful', `and kind = 'loan'`);
    expect(loans.length).toBeGreaterThanOrEqual(2);
    const ratings = await sql`select id, rating from banker.borrowers where game_id = ${demo.gameId}`;
    for (const l of loans) expect(ratings.find((r) => r.id === l.counterparty_id)!.rating, l.counterparty_id!).toBe('A');
    expect((await deals('careful', `and kind = 'deposit_retail'`)).length).toBeGreaterThan(0);
    expect((await deals('careful', `and kind = 'bond_holding'`)).length).toBeGreaterThan(0);
  });

  test('«Кредитный»: больше всех кредитов, среди них рискованные заёмщики C и D', async () => {
    const counts: Record<string, number> = {};
    for (const t of DEMO_TEAMS) counts[t.key] = (await deals(t.key, `and kind = 'loan'`)).length;
    expect(counts.lender).toBeGreaterThanOrEqual(6);
    expect(counts.lender).toBe(Math.max(...Object.values(counts)));
    const ratings = await sql`select id, rating from banker.borrowers where game_id = ${demo.gameId}`;
    const risky = (await deals('lender', `and kind = 'loan'`)).filter((l) => ['C', 'D'].includes(ratings.find((r) => r.id === l.counterparty_id)!.rating));
    expect(risky.length).toBeGreaterThanOrEqual(4);
  });

  test('«Межбанковский»: занимает на рынке и принял предложение крупного вкладчика', async () => {
    expect((await deals('interbank', `and kind = 'interbank_borrow'`)).length).toBeGreaterThanOrEqual(2);
    const offers = await sql`select status from banker.offers where bank_id = ${idOf('interbank')}`;
    expect(offers.map((o) => o.status)).toEqual(['accepted']);
  });

  test('«Рисковый»: нарушает нормативы, платит штрафы, в том числе по итогам проверки регулятора', async () => {
    expect(await violations('risky')).toBeGreaterThan(0);
    const bank = await loadBank(sql, idOf('risky'));
    expect(balanceOf(bank, 'EXP_FINES').gt(0)).toBe(true);
    expect((await sql`select count(*)::int as n from banker.entries where bank_id = ${idOf('risky')} and kind = 'fine_inspection'`)[0].n).toBeGreaterThan(0);
    for (const key of ['careful', 'balanced']) expect((await sql`select count(*)::int as n from banker.entries where bank_id = ${idOf(key)} and kind = 'fine_inspection'`)[0].n, key).toBe(0);
  });

  test('«Сбалансированный»: вклады, кредиты, облигации и участие в межбанке; выставил заявки, их приняли', async () => {
    expect(await violations('balanced')).toBe(0);
    for (const kind of ['deposit_corp', 'loan', 'bond_holding', 'interbank_lend']) expect((await deals('balanced', `and kind = '${kind}'`)).length, kind).toBeGreaterThan(0);
    expect((await sql`select count(*)::int as n from banker.market_orders where bank_id = ${idOf('balanced')}`)[0].n).toBeGreaterThanOrEqual(2);
  });

  test('события: ставки, крупный вкладчик, курс, массовое снятие, проверка; у каждого банка есть новости; игроки видят свои операции в истории', async () => {
    const types = (await sql`select type from banker.events where game_id = ${demo.gameId} order by day, created_at`).map((r) => r.type);
    for (const t of ['rate_hike', 'big_depositor', 'fx_change', 'mass_withdrawal', 'inspection']) expect(types, t).toContain(t);
    for (const team of demo.teams) {
      expect((await sql`select count(*)::int as n from banker.news where bank_id = ${team.bankId}`)[0].n, team.name).toBeGreaterThan(0);
      expect((await sql`select count(*)::int as n from banker.operations where bank_id = ${team.bankId}`)[0].n, team.name).toBeGreaterThan(0);
    }
  });

  test('никакой скрытой случайности: второй запуск даёт ту же прибыль у каждого банка до копейки', async () => {
    const profit = async (g: typeof demo) => Object.fromEntries(await Promise.all(g.teams.map(async (t) => [t.name, (await import('../../src/engine/ledger')).balanceSheet(await loadBank(sql, t.bankId)).profit.toFixed(2)])));
    const second = await createDemoGame(sql, { name: 'Демо-игра 2' });
    expect(second.skipped).toEqual([]);
    expect(await profit(second)).toEqual(await profit(demo));
  });

  test('stopDay: 5 и 12 работают; вне 2…30 и не целое — отказ до создания игры', async () => {
    const short = await createDemoGame(sql, { name: 'Короткая', stopDay: 5 });
    expect(short.stoppedAtDay).toBe(5);
    expect((await sql`select current_day from banker.games where id = ${short.gameId}`)[0].current_day).toBe(5);
    const before = (await sql`select count(*)::int as n from banker.games`)[0].n as number;
    for (const bad of [1, 31, 0, -3, 4.5, Number.NaN]) await expect(createDemoGame(sql, { stopDay: bad }), String(bad)).rejects.toThrow(/день|2/i);
    expect((await sql`select count(*)::int as n from banker.games`)[0].n).toBe(before);
  });
});
