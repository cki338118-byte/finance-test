import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BN, D } from '../../src/engine/money';
import { balanceSheet } from '../../src/engine/ledger';
import { hashPassword } from '../../src/server/auth';
import { loadBank } from '../../src/server/persistence';
import { closeRuntime } from '../../src/server/runtime';
import { addBank, advanceToDay, commitOp, createGame, startGame } from '../../src/server/service';
import { POST as login } from '../../src/app/api/login/route';
import { GET as calendar } from '../../src/app/api/bank/calendar/route';
import { GET as risks } from '../../src/app/api/bank/risks/route';
import { GET as earnings } from '../../src/app/api/bank/earnings/route';
import { GET as finance } from '../../src/app/api/bank/finance/route';
import { GET as history } from '../../src/app/api/bank/history/route';
import { GET as news } from '../../src/app/api/bank/news/route';
import { GET as rating } from '../../src/app/api/rating/route';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const get = (path: string, cookie?: string) => new Request(`http://localhost${path}`, { method: 'GET', headers: cookie ? { cookie } : {} });

maybe('данные экранов (часть 2) через API', () => {
  let sql: Sql;
  let alpha: { bankId: string; cookie: string };
  let beta: { bankId: string; cookie: string };

  const enter = async (team: string) => {
    const res = await login(new Request('http://localhost/api/login', { method: 'POST', body: JSON.stringify({ team, password: 'пароль' }) }));
    return (res.headers.get('set-cookie') ?? '').split(';')[0];
  };
  const body = async (res: Response) => JSON.parse(await res.text());

  beforeAll(async () => {
    sql = await freshDb();
    process.env.DATABASE_URL = urlOf(sql);
    process.env.SESSION_SECRET = 'test-secret-test-secret-test-secret-1234';
    const { gameId } = await createGame(sql, { name: 'Занятие', seed: 4 });
    const a = await addBank(sql, gameId, { name: 'Альфа', passwordHash: hashPassword('пароль') });
    const b = await addBank(sql, gameId, { name: 'Бета', passwordHash: hashPassword('пароль') });
    await startGame(sql, gameId);
    await commitOp(sql, { bankId: a.bankId, idempotencyKey: 'key-alpha-0001', input: { type: 'raise', instrument: 'deposit_corp', amount: BN(10), termDays: 30 } });
    await advanceToDay(sql, gameId, 6);
    alpha = { bankId: a.bankId, cookie: await enter('Альфа') };
    beta = { bankId: b.bankId, cookie: await enter('Бета') };
  }, 120_000);
  afterAll(async () => { await closeRuntime(); await closeDb(sql); });

  test('все маршруты требуют входа', async () => {
    for (const [h, p] of [[calendar, '/c'], [risks, '/r'], [earnings, '/e'], [finance, '/f'], [history, '/h'], [news, '/n'], [rating, '/g']] as const) {
      expect((await h(get(p))).status, p).toBe(401);
    }
  });

  test('календарь: режим и якорь проверяются; по умолчанию — месяц', async () => {
    expect((await calendar(get('/api/bank/calendar?mode=year', alpha.cookie))).status).toBe(400);
    expect((await calendar(get('/api/bank/calendar?mode=day&anchor=abc', alpha.cookie))).status).toBe(400);
    expect((await calendar(get('/api/bank/calendar?mode=day&anchor=-3', alpha.cookie))).status).toBe(400);
    expect((await calendar(get('/api/bank/calendar?anchor=9999999', alpha.cookie))).status).toBe(400);
    const ok = await body(await calendar(get('/api/bank/calendar', alpha.cookie)));
    expect(ok.mode).toBe('month');
    expect(ok.today).toBe(6);
    expect(ok.days.length).toBeGreaterThan(0);
    const week = await body(await calendar(get('/api/bank/calendar?mode=week&anchor=8', alpha.cookie)));
    expect(week.days.map((d: { day: number }) => d.day)).toEqual([8, 9, 10, 11, 12, 13, 14]);
  });

  test('риски, прибыль, финансы, история: ответы есть, данные только своего банка', async () => {
    const r = await body(await risks(get('/x', alpha.cookie)));
    expect(r.risks).toHaveLength(5);
    const e = await body(await earnings(get('/x', alpha.cookie)));
    expect(e.income).toHaveLength(5);
    expect(e.enoughData).toBe(true);
    const f = await body(await finance(get('/x', alpha.cookie)));
    expect(f.norms).toHaveLength(6);
    const h = await body(await history(get('/api/bank/history?limit=5', alpha.cookie)));
    expect(h.items.length).toBeLessThanOrEqual(5);
    for (const text of [JSON.stringify(r), JSON.stringify(e), JSON.stringify(f), JSON.stringify(h)]) {
      expect(text).not.toContain('Бета');
      expect(text).not.toContain(beta.bankId);
    }
  });

  test('история: лимит проверяется', async () => {
    expect((await history(get('/api/bank/history?limit=abc', alpha.cookie))).status).toBe(400);
    expect((await history(get('/api/bank/history?limit=100000', alpha.cookie))).status).toBe(400);
  });

  test('история содержит операцию игрока по-человечески', async () => {
    const h = await body(await history(get('/api/bank/history?limit=200', alpha.cookie)));
    expect(h.items.some((i: { title: string; cash: string | null }) => i.title.includes('Привлечено: депозит предприятий') && i.cash === BN(10).toFixed(2))).toBe(true);
  });

  test('новости: фильтр «после номера»', async () => {
    const all = await body(await news(get('/api/bank/news', alpha.cookie)));
    expect(Array.isArray(all.items)).toBe(true);
    const last = all.items.length ? Math.max(...all.items.map((n: { id: number }) => n.id)) : 0;
    expect((await body(await news(get(`/api/bank/news?since=${last}`, alpha.cookie)))).items).toEqual([]);
    expect((await news(get('/api/bank/news?since=abc', alpha.cookie))).status).toBe(400);
  });

  test('рейтинг: прибыль в таблице совпадает с прибылью по проводкам движка; свой банк помечен', async () => {
    const r = await body(await rating(get('/x', alpha.cookie)));
    expect(r.rows).toHaveLength(2);
    const mine = r.rows.find((x: { mine: boolean }) => x.mine);
    expect(mine.name).toBe('Альфа');
    const profit = balanceSheet(await loadBank(sql, alpha.bankId)).profit;
    expect(D(mine.netProfit).toFixed(2)).toBe(profit.toFixed(2));
    expect(r.myRank).toBeGreaterThanOrEqual(1);
  });
});
