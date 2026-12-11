import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BN, D } from '../../src/engine/money';
import { balanceOf } from '../../src/engine/ledger';
import { hashPassword } from '../../src/server/auth';
import { loadBank } from '../../src/server/persistence';
import { closeRuntime } from '../../src/server/runtime';
import { addBank, createGame, listOrders, setPaused, startGame, triggerEvent, verifyRoundBalance } from '../../src/server/service';
import { POST as login } from '../../src/app/api/login/route';
import { GET as marketBoard } from '../../src/app/api/market/route';
import { POST as preview } from '../../src/app/api/bank/preview/route';
import { POST as commit } from '../../src/app/api/bank/commit/route';
import { POST as place } from '../../src/app/api/market/place/route';
import { POST as take } from '../../src/app/api/market/take/route';
import { POST as cancel } from '../../src/app/api/market/cancel/route';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

const post = (path: string, body: unknown, cookie?: string) => new Request(`http://localhost${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: typeof body === 'string' ? body : JSON.stringify(body),
});
const get = (path: string, cookie?: string) => new Request(`http://localhost${path}`, { method: 'GET', headers: cookie ? { cookie } : {} });
const body = async (res: Response) => JSON.parse(await res.text());

let seq = 0;
const key = () => `key-${Date.now().toString(36)}-${++seq}`.padEnd(12, '0');

const deposit = (billions: number, termDays = 30) => ({ type: 'raise', instrument: 'deposit_corp', amount: BN(billions).toFixed(2), termDays });

maybe('операции и межбанк через API', () => {
  let sql: Sql;
  let gameId: string;
  let alpha: { bankId: string; cookie: string };
  let beta: { bankId: string; cookie: string };

  const enter = async (team: string) => {
    const res = await login(post('/api/login', { team, password: 'пароль' }));
    return (res.headers.get('set-cookie') ?? '').split(';')[0];
  };
  const count = async (table: string, bankId: string) => {
    const [r] = await sql.unsafe(`select count(*)::int as n from banker.${table} where bank_id = $1`, [bankId]);
    return r.n as number;
  };
  const cashOf = async (bankId: string) => balanceOf(await loadBank(sql, bankId), 'CASH');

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

  test('все маршруты требуют входа', async () => {
    for (const [h, p] of [[preview, '/p'], [commit, '/c'], [place, '/pl'], [take, '/t'], [cancel, '/x']] as const) {
      expect((await h(post(p, {}))).status, p).toBe(401);
    }
  });

  describe('предпросмотр', () => {
    test('ничего не пишет в базу и показывает условия дословно по-русски', async () => {
      const before = [await count('deals', alpha.bankId), await count('entries', alpha.bankId), await count('operations', alpha.bankId)];
      const res = await preview(post('/api/bank/preview', { input: deposit(200) }, alpha.cookie));
      expect(res.status).toBe(200);
      const p = await body(res);
      expect(p.ok).toBe(true);
      expect(p.headline).toMatch(/^Вы привлечёте 200 млрд сумов на 30 дней под [\d,]+% годовых\. Проценты составят .* Возврат основной суммы — 30-го числа\./);
      expect(p.termsHash).toMatch(/^[0-9a-f]{64}$/);
      expect(p.flows.length).toBeGreaterThan(0);
      expect(D(p.after.cash).minus(p.before.cash).toFixed(2)).toBe(BN(200).toFixed(2));
      expect([await count('deals', alpha.bankId), await count('entries', alpha.bankId), await count('operations', alpha.bankId)]).toEqual(before);
    });

    test('отказ движка — это обычный ответ 200 с ok:false и понятной причиной (пока игрок вводит сумму)', async () => {
      const res = await preview(post('/api/bank/preview', { input: deposit(9000) }, alpha.cookie));
      expect(res.status).toBe(200);
      const p = await body(res);
      expect(p.ok).toBe(false);
      expect(p.blockers[0].message).toMatch(/[А-Яа-я]/);
      expect(p.blockers[0].message).toContain('Сегодня можно привлечь ещё не больше');
    });
  });

  describe('подтверждение', () => {
    test('с хэшем из предпросмотра: applied, сделка и деньги появились; повтор с тем же ключом — replayed без второй сделки', async () => {
      const input = deposit(200);
      const p = await body(await preview(post('/api/bank/preview', { input }, alpha.cookie)));
      const deals = await count('deals', alpha.bankId);
      const cash = await cashOf(alpha.bankId);
      const idempotencyKey = key();
      const res = await commit(post('/api/bank/commit', { input, idempotencyKey, expectedHash: p.termsHash }, alpha.cookie));
      expect(res.status).toBe(200);
      const done = await body(res);
      expect(done.status).toBe('applied');
      expect(done.preview.headline).toBe(p.headline);
      expect(await count('deals', alpha.bankId)).toBe(deals + 1);
      expect((await cashOf(alpha.bankId)).minus(cash).toFixed(2)).toBe(BN(200).toFixed(2));

      const again = await body(await commit(post('/api/bank/commit', { input, idempotencyKey, expectedHash: p.termsHash }, alpha.cookie)));
      expect(again.status).toBe('replayed');
      expect(again.preview.headline).toBe(p.headline);
      expect(await count('deals', alpha.bankId)).toBe(deals + 1);
    });

    test('четыре одновременных подтверждения с одним ключом дают одну сделку', async () => {
      const input = deposit(10, 14);
      const idempotencyKey = key();
      const deals = await count('deals', alpha.bankId);
      const results = await Promise.all(Array.from({ length: 4 }, () => commit(post('/api/bank/commit', { input, idempotencyKey }, alpha.cookie))));
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      const statuses = (await Promise.all(results.map(body))).map((x) => x.status).sort();
      expect(statuses).toEqual(['applied', 'replayed', 'replayed', 'replayed']);
      expect(await count('deals', alpha.bankId)).toBe(deals + 1);
    });

    test('условия изменились после предпросмотра → 409 terms_changed по-русски, в базе ничего нового; новый предпросмотр проходит', async () => {
      const input = deposit(20, 21);
      const p = await body(await preview(post('/api/bank/preview', { input }, alpha.cookie)));
      await triggerEvent(sql, gameId, { type: 'rate_hike', deltaRate: D('0.02') });
      const deals = await count('deals', alpha.bankId);
      const ops = await count('operations', alpha.bankId);
      const res = await commit(post('/api/bank/commit', { input, idempotencyKey: key(), expectedHash: p.termsHash }, alpha.cookie));
      expect(res.status).toBe(409);
      const err = await body(res);
      expect(err.error.code).toBe('terms_changed');
      expect(err.error.message).toMatch(/Условия изменились/);
      expect(await count('deals', alpha.bankId)).toBe(deals);
      expect(await count('operations', alpha.bankId)).toBe(ops);

      const fresh = await body(await preview(post('/api/bank/preview', { input }, alpha.cookie)));
      expect(fresh.termsHash).not.toBe(p.termsHash);
      const ok = await commit(post('/api/bank/commit', { input, idempotencyKey: key(), expectedHash: fresh.termsHash }, alpha.cookie));
      expect(ok.status).toBe(200);
    });

    test('отказ движка (дневной лимит) → 422 с кодом и русским текстом, ключ не занят, ничего не записано', async () => {
      const idempotencyKey = key();
      const deals = await count('deals', alpha.bankId);
      const res = await commit(post('/api/bank/commit', { input: deposit(9000), idempotencyKey }, alpha.cookie));
      expect(res.status).toBe(422);
      const err = await body(res);
      expect(err.error.message).toContain('Сегодня можно привлечь ещё не больше');
      expect(err.error.code).toBe(err.blockers[0].code);
      expect(err.blockers[0].message).toBe(err.error.message);
      expect(await count('deals', alpha.bankId)).toBe(deals);
      const [{ n }] = await sql`select count(*)::int as n from banker.operations where bank_id = ${alpha.bankId} and idempotency_key = ${idempotencyKey}`;
      expect(n).toBe(0);
    });
  });

  describe('мусорные и чужие данные', () => {
    const garbage: [string, unknown][] = [
      ['не JSON', '{{ не json'],
      ['пустое тело', ''],
      ['null', 'null'],
      ['массив', []],
      ['число вместо объекта', 42],
      ['сумма числом, а не строкой', { input: { type: 'raise', instrument: 'deposit_corp', amount: 200, termDays: 30 }, idempotencyKey: 'key-garbage-1' }],
      ['неизвестный вид операции', { input: { type: 'steal', amount: '1.00' }, idempotencyKey: 'key-garbage-2' }],
      ['лишнее поле', { input: deposit(1), idempotencyKey: 'key-garbage-3', extra: 1 }],
      ['слишком короткий ключ', { input: deposit(1), idempotencyKey: 'x' }],
      ['ключ не строка', { input: deposit(1), idempotencyKey: 12345678 }],
      ['хэш не хэш', { input: deposit(1), idempotencyKey: 'key-garbage-4', expectedHash: 'abc' }],
      ['срок строкой', { input: { type: 'raise', instrument: 'deposit_corp', amount: '1.00', termDays: '30' }, idempotencyKey: 'key-garbage-5' }],
    ];
    test.each(garbage)('commit: %s → 400, а не 500', async (_n, payload) => {
      const res = await commit(post('/api/bank/commit', payload, alpha.cookie));
      expect(res.status).toBe(400);
      expect((await body(res)).error.message).toMatch(/[А-Яа-я]/);
    });
    test.each(garbage.slice(0, 5))('preview: %s → 400', async (_n, payload) => {
      expect((await preview(post('/api/bank/preview', payload, alpha.cookie))).status).toBe(400);
    });
    test('слишком большое тело → 413', async () => {
      const res = await commit(post('/api/bank/commit', { input: deposit(1), idempotencyKey: 'key-big-0001', pad: 'x'.repeat(20_000) }, alpha.cookie));
      expect(res.status).toBe(413);
    });

    test('bankId в теле не принимается; операция идёт только по банку из сессии', async () => {
      const betaDeals = await count('deals', beta.bankId);
      const alphaDeals = await count('deals', alpha.bankId);
      const smuggled = await commit(post('/api/bank/commit', { input: deposit(1), idempotencyKey: key(), bankId: beta.bankId }, alpha.cookie));
      expect(smuggled.status).toBe(400);
      const ok = await commit(post('/api/bank/commit', { input: deposit(1), idempotencyKey: key() }, alpha.cookie));
      expect(ok.status).toBe(200);
      expect(await count('deals', beta.bankId)).toBe(betaDeals);
      expect(await count('deals', alpha.bankId)).toBe(alphaDeals + 1);
    });

    test('чужой идентификатор сделки в операции даёт отказ, а не изменение чужого банка', async () => {
      const [betaDeal] = await sql`select id from banker.deals where bank_id = ${beta.bankId} and kind = 'deposit_corp' and status = 'active' limit 1`;
      const before = await count('entries', beta.bankId);
      const res = await commit(post('/api/bank/commit', { input: { type: 'extend_deposit', dealId: betaDeal.id, extraDays: 5, amount: '1000000000.00' }, idempotencyKey: key() }, alpha.cookie));
      expect(res.status).toBe(422);
      expect(await count('entries', beta.bankId)).toBe(before);
    });
  });

  describe('межбанковский рынок', () => {
    const order = (over: Record<string, unknown> = {}) => ({ side: 'offer', amount: BN(10).toFixed(2), rate: '0.16', termDays: 5, idempotencyKey: key(), ...over });

    test('размещение, видно другому банку, принятие: деньги зеркально, баланс сходится, платежи в календарях', async () => {
      const placed = await place(post('/api/market/place', order(), alpha.cookie));
      expect(placed.status).toBe(200);
      const { orderId } = await body(placed);
      expect(typeof orderId).toBe('string');

      const board = await body(await marketBoard(get('/api/market', beta.cookie)));
      const seen = board.orders.find((o: { id: string }) => o.id === orderId);
      expect(seen.bankName).toBe('Альфа');
      expect(board.mine.some((o: { id: string }) => o.id === orderId)).toBe(false);

      const [a0, b0] = [await cashOf(alpha.bankId), await cashOf(beta.bankId)];
      const idempotencyKey = key();
      const took = await take(post('/api/market/take', { orderId, amount: BN(10).toFixed(2), idempotencyKey }, beta.cookie));
      expect(took.status).toBe(200);
      expect((await body(took)).status).toBe('applied');
      expect((await cashOf(alpha.bankId)).minus(a0).toFixed(2)).toBe(BN(-10).toFixed(2));   // Альфа дала в долг
      expect((await cashOf(beta.bankId)).minus(b0).toFixed(2)).toBe(BN(10).toFixed(2));     // Бета получила
      expect((await body(await take(post('/api/market/take', { orderId, amount: BN(10).toFixed(2), idempotencyKey }, beta.cookie)))).status).toBe('replayed');
      expect((await cashOf(beta.bankId)).minus(b0).toFixed(2)).toBe(BN(10).toFixed(2));

      const flows = async (bankId: string, direction: string) => (await sql`select 1 from banker.cash_flows where bank_id = ${bankId} and direction = ${direction} and status = 'scheduled' and kind = 'principal' and amount = ${BN(10).toFixed(2)}`).length;
      expect(await flows(alpha.bankId, 'in')).toBeGreaterThan(0);
      expect(await flows(beta.bankId, 'out')).toBeGreaterThan(0);
      expect((await verifyRoundBalance(sql, gameId)).ok).toBe(true);
    });

    test('частичное принятие оставляет остаток заявки', async () => {
      const { orderId } = await body(await place(post('/api/market/place', order({ amount: BN(10).toFixed(2) }), alpha.cookie)));
      expect((await take(post('/api/market/take', { orderId, amount: BN(4).toFixed(2), idempotencyKey: key() }, beta.cookie))).status).toBe(200);
      const left = (await listOrders(sql, gameId)).find((o) => o.id === orderId)!;
      expect(left.remaining.toFixed(2)).toBe(BN(6).toFixed(2));
    });

    test('свою заявку принять нельзя: 422 own_order', async () => {
      const { orderId } = await body(await place(post('/api/market/place', order(), alpha.cookie)));
      const res = await take(post('/api/market/take', { orderId, amount: BN(10).toFixed(2), idempotencyKey: key() }, alpha.cookie));
      expect(res.status).toBe(422);
      expect((await body(res)).error.code).toBe('own_order');
    });

    test('чужую заявку снять нельзя (404), она остаётся; свою — можно', async () => {
      const { orderId } = await body(await place(post('/api/market/place', order(), alpha.cookie)));
      const res = await cancel(post('/api/market/cancel', { orderId }, beta.cookie));
      expect(res.status).toBe(404);
      expect((await listOrders(sql, gameId)).some((o) => o.id === orderId)).toBe(true);
      expect((await cancel(post('/api/market/cancel', { orderId }, alpha.cookie))).status).toBe(200);
      expect((await listOrders(sql, gameId)).some((o) => o.id === orderId)).toBe(false);
    });

    test('несуществующая заявка при принятии — 404; ошибки размещения по-русски (меньше минимального лота) — 422', async () => {
      const missing = await take(post('/api/market/take', { orderId: 'no-such-order', amount: BN(1).toFixed(2), idempotencyKey: key() }, beta.cookie));
      expect(missing.status).toBe(404);
      const small = await place(post('/api/market/place', order({ amount: '1000.00' }), alpha.cookie));
      expect(small.status).toBe(422);
      expect((await body(small)).error.message).toContain('Минимальная сумма сделки');
    });

    test('повтор размещения с тем же ключом возвращает ту же заявку', async () => {
      const o = order();
      const first = await body(await place(post('/api/market/place', o, alpha.cookie)));
      const second = await body(await place(post('/api/market/place', o, alpha.cookie)));
      expect(second.orderId).toBe(first.orderId);
    });

    test('двойной клик «Принять» (параллельно, один ключ) даёт одну сделку', async () => {
      const { orderId } = await body(await place(post('/api/market/place', order({ amount: BN(8).toFixed(2) }), alpha.cookie)));
      const idempotencyKey = key();
      const b0 = await cashOf(beta.bankId);
      const rs = await Promise.all([1, 2, 3].map(() => take(post('/api/market/take', { orderId, amount: BN(8).toFixed(2), idempotencyKey }, beta.cookie))));
      expect(rs.map((r) => r.status)).toEqual([200, 200, 200]);
      expect((await cashOf(beta.bankId)).minus(b0).toFixed(2)).toBe(BN(8).toFixed(2));
    });

    test('мусор в заявках → 400', async () => {
      for (const [h, p] of [
        [place, '/api/market/place'], [take, '/api/market/take'], [cancel, '/api/market/cancel'],
      ] as const) {
        expect((await h(post(p, 'не json', alpha.cookie))).status, p).toBe(400);
        expect((await h(post(p, [], alpha.cookie))).status, p).toBe(400);
        expect((await h(post(p, { bankId: beta.bankId }, alpha.cookie))).status, p).toBe(400);
      }
    });
  });

  test('игра на паузе: подтверждение и размещение заявки отклоняются по-русски, предпросмотр показывает причину', async () => {
    await setPaused(sql, gameId, true);
    try {
      const deals = await count('deals', alpha.bankId);
      const res = await commit(post('/api/bank/commit', { input: deposit(1), idempotencyKey: key() }, alpha.cookie));
      expect(res.status).toBe(422);
      const err = await body(res);
      expect(err.error.code).toBe('game_not_running');
      expect(err.error.message).toContain('Игра на паузе');
      expect(await count('deals', alpha.bankId)).toBe(deals);
      const p = await body(await preview(post('/api/bank/preview', { input: deposit(1) }, alpha.cookie)));
      expect(p.ok).toBe(false);
      expect(p.blockers[0].message).toContain('Игра на паузе');
      const o = await place(post('/api/market/place', { side: 'offer', amount: BN(10).toFixed(2), rate: '0.16', termDays: 5, idempotencyKey: key() }, alpha.cookie));
      expect(o.status).toBe(422);
    } finally {
      await setPaused(sql, gameId, false);
    }
  });
});
