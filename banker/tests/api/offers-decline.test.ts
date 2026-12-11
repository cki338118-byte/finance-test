import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BN, D } from '../../src/engine/money';
import { hashPassword } from '../../src/server/auth';
import { closeRuntime } from '../../src/server/runtime';
import { addBank, createGame, startGame, triggerEvent } from '../../src/server/service';
import { POST as login } from '../../src/app/api/login/route';
import { GET as instruments } from '../../src/app/api/bank/instruments/route';
import { POST as decline } from '../../src/app/api/bank/offers/decline/route';
import { POST as commit } from '../../src/app/api/bank/commit/route';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const post = (path: string, body: unknown, cookie?: string) => new Request(`http://localhost${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: typeof body === 'string' ? body : JSON.stringify(body),
});
const get = (path: string, cookie: string) => new Request(`http://localhost${path}`, { headers: { cookie } });

maybe('отклонить предложение вкладчика через API', () => {
  let sql: Sql;
  let gameId: string;
  let alpha: { bankId: string; cookie: string };
  let beta: { bankId: string; cookie: string };

  const enter = async (team: string) => (await login(post('/api/login', { team, password: 'пароль' }))).headers.get('set-cookie')!.split(';')[0];
  const offerIds = async (bankId: string) => (await sql`select id, status from banker.offers where bank_id = ${bankId} order by id`);
  const give = (bankId: string) => triggerEvent(sql, gameId, { type: 'big_depositor', bankId, amount: BN(50), termDays: 30, rate: D('0.17'), expiresDay: 9 });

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
  }, 120_000);
  afterAll(async () => { await closeRuntime(); await closeDb(sql); });

  test('без входа — 401', async () => {
    expect((await decline(post('/api/bank/offers/decline', { offerId: 'x' }))).status).toBe(401);
  });

  test('отклонение: 200, предложение пропало с экрана, в базе «declined»; повтор безопасен', async () => {
    await give(alpha.bankId);
    const [{ id }] = await offerIds(alpha.bankId);
    expect((await (await instruments(get('/api/bank/instruments', alpha.cookie))).json()).offers).toHaveLength(1);
    const res = await decline(post('/api/bank/offers/decline', { offerId: id }, alpha.cookie));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'declined' });
    expect((await (await instruments(get('/api/bank/instruments', alpha.cookie))).json()).offers).toHaveLength(0);
    expect((await offerIds(alpha.bankId))[0].status).toBe('declined');
    const again = await decline(post('/api/bank/offers/decline', { offerId: id }, alpha.cookie));
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ status: 'declined' });
  });

  test('отклонённое предложение принять нельзя', async () => {
    const [{ id }] = await offerIds(alpha.bankId);
    const res = await commit(post('/api/bank/commit', { input: { type: 'accept_offer', offerId: id }, idempotencyKey: 'key-accept-after-decline' }, alpha.cookie));
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe('offer_not_open');
  });

  test('чужое предложение отклонить нельзя: 422 «Такого предложения нет», у владельца оно остаётся открытым', async () => {
    await give(beta.bankId);
    const [{ id }] = await offerIds(beta.bankId);
    const res = await decline(post('/api/bank/offers/decline', { offerId: id }, alpha.cookie));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error.code).toBe('offer_not_found');
    expect(body.error.message).toBe('Такого предложения нет.');
    expect((await offerIds(beta.bankId))[0].status).toBe('open');
  });

  test('мусор: не JSON, массив, лишние поля, bankId в теле, не строка → 400', async () => {
    for (const payload of ['{{', '[]', 'null', { offerId: 'abc', bankId: beta.bankId }, { offerId: 123 }, {}, { offerId: '' }]) {
      const res = await decline(post('/api/bank/offers/decline', payload, alpha.cookie));
      expect(res.status, JSON.stringify(payload)).toBe(400);
    }
  });
});
