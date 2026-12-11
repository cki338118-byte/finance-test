import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BN, D } from '../../src/engine/money';
import { hashPassword } from '../../src/server/auth';
import { closeRuntime } from '../../src/server/runtime';
import { addBank, createGame, placeOrder, startGame } from '../../src/server/service';
import { POST as login } from '../../src/app/api/login/route';
import { GET as overview } from '../../src/app/api/bank/overview/route';
import { GET as instruments } from '../../src/app/api/bank/instruments/route';
import { GET as loanOptions } from '../../src/app/api/bank/loan-options/route';
import { GET as market } from '../../src/app/api/market/route';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

const post = (path: string, body: unknown) => new Request(`http://localhost${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const get = (path: string, cookie?: string) => new Request(`http://localhost${path}`, { method: 'GET', headers: cookie ? { cookie } : {} });

maybe('данные экранов (часть 1) через API', () => {
  let sql: Sql;
  let alpha: { bankId: string; cookie: string };
  let beta: { bankId: string; cookie: string };
  let gameId: string;

  const enter = async (team: string) => {
    const res = await login(post('/api/login', { team, password: 'пароль' }));
    return (res.headers.get('set-cookie') ?? '').split(';')[0];
  };

  beforeAll(async () => {
    sql = await freshDb();
    process.env.DATABASE_URL = urlOf(sql);
    process.env.SESSION_SECRET = 'test-secret-test-secret-test-secret-1234';
    ({ gameId } = await createGame(sql, { name: 'Занятие', seed: 4 }));
    const a = await addBank(sql, gameId, { name: 'Альфа', passwordHash: hashPassword('пароль') });
    const b = await addBank(sql, gameId, { name: 'Бета', passwordHash: hashPassword('пароль') });
    await startGame(sql, gameId);
    alpha = { bankId: a.bankId, cookie: await enter('Альфа') };
    beta = { bankId: b.bankId, cookie: await enter('Бета') };
  });
  afterAll(async () => { await closeRuntime(); await closeDb(sql); });

  test('все четыре ответа требуют входа', async () => {
    for (const h of [overview, instruments, loanOptions, market]) expect((await h(get('/x'))).status).toBe(401);
  });

  test('обзор: девять показателей, три ответа, новости', async () => {
    const res = await overview(get('/api/bank/overview', alpha.cookie));
    expect(res.status).toBe(200);
    const body = JSON.parse(await res.text());
    expect(body.kpis).toHaveLength(9);
    expect(body.threeAnswers.money).toContain('млрд сумов');
    expect(Array.isArray(body.news)).toBe(true);
  });

  test('привлечение и кредиты: данные есть, лимит первого дня полный', async () => {
    const ins = JSON.parse(await (await instruments(get('/x', alpha.cookie))).text());
    expect(ins.instruments).toHaveLength(7);
    expect(ins.instruments.find((i: { key: string }) => i.key === 'deposit_retail').limitLeft).toBe(BN(200).toFixed(2));
    const lo = JSON.parse(await (await loanOptions(get('/x', alpha.cookie))).text());
    expect(lo.borrowers).toHaveLength(20);
  });

  test('Review 2: личные данные не смешиваются; параметр ?bankId= игнорируется; чужое название не утекает', async () => {
    for (const h of [overview, instruments, loanOptions]) {
      const own = await (await h(get('/x', alpha.cookie))).text();
      const spoofed = await (await h(get(`/x?bankId=${beta.bankId}`, alpha.cookie))).text();
      expect(spoofed).toBe(own);
      expect(own).not.toContain('Бета');
      expect(own).not.toContain(beta.bankId);
    }
  });

  test('рынок: заявка Альфы видна Бете с названием и пояснением, Альфа видит её среди своих', async () => {
    const placed = await placeOrder(sql, { bankId: alpha.bankId, idempotencyKey: 'key-alpha-0001', side: 'offer', amount: BN(10), rate: D('0.16'), termDays: 5 });
    expect(placed).toHaveProperty('orderId');
    const forBeta = JSON.parse(await (await market(get('/api/market', beta.cookie))).text());
    expect(forBeta.orders).toHaveLength(1);
    expect(forBeta.orders[0]).toMatchObject({ bankName: 'Альфа', sideText: 'Даёт в долг', mine: false });
    expect(forBeta.orders[0].explain).toContain('Вы получите 10 млрд сумов');
    expect(forBeta.mine).toHaveLength(0);
    const forAlpha = JSON.parse(await (await market(get('/api/market', alpha.cookie))).text());
    expect(forAlpha.orders).toHaveLength(0);
    expect(forAlpha.mine).toHaveLength(1);
    expect(forAlpha.mine[0].mine).toBe(true);
    expect(forBeta.minLot).toBe(BN(1).toFixed(2));
  });
});
