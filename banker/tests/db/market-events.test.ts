import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { BN, D } from '../../src/engine/money';
import { balanceOf } from '../../src/engine/ledger';
import { loadBank, loadGame } from '../../src/server/persistence';
import {
  GameStateError, addBank, advanceToDay, cancelOrder, closeDay, createGame, listNews, listOrders, placeOrder, startGame, takeOrder,
  triggerEvent, verifyRoundBalance,
} from '../../src/server/service';
import { closeDb, freshDb, TEST_DATABASE_URL, type Sql } from './setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

maybe('межбанк, события и новости в базе', () => {
  let sql: Sql;
  beforeAll(async () => { sql = await freshDb(); });
  afterAll(async () => { await closeDb(sql); });

  async function makeGame(names = ['Альфа', 'Бета', 'Гамма'], start = true) {
    const { gameId } = await createGame(sql, { name: 'Игра', seed: 9 });
    const ids: string[] = [];
    for (const name of names) ids.push((await addBank(sql, gameId, { name, passwordHash: 'x' })).bankId);
    if (start) await startGame(sql, gameId);
    return { gameId, ids };
  }
  const offer = (bankId: string, amount = 10, termDays = 5) =>
    placeOrder(sql, { bankId, idempotencyKey: randomUUID(), side: 'offer', amount: BN(amount), rate: D('0.16'), termDays });
  const cash = async (bankId: string) => balanceOf(await loadBank(sql, bankId), 'CASH');
  const rows = (text: string, ...params: unknown[]) => sql.unsafe(text, params as never[]);

  test('заявка принимается: деньги, зеркальные сделки и платежи у обеих сторон, баланс сходится', async () => {
    const { gameId, ids } = await makeGame();
    const [alpha, beta] = ids;
    const placed = await offer(alpha);
    expect(placed).toHaveProperty('orderId');
    const orderId = (placed as { orderId: string }).orderId;
    const [a0, b0] = [await cash(alpha), await cash(beta)];
    const r = await takeOrder(sql, { bankId: beta, orderId, amount: BN(10), idempotencyKey: randomUUID() });
    expect(r).toMatchObject({ status: 'applied' });
    expect((await cash(alpha)).eq(a0.minus(BN(10)))).toBe(true);
    expect((await cash(beta)).eq(b0.plus(BN(10)))).toBe(true);
    const flows = async (bankId: string, kind: string) => rows(`select f.due_day, f.kind, f.direction, f.amount::text as amount from banker.cash_flows f join banker.deals d on d.id = f.deal_id where f.bank_id = $1 and d.kind = '${kind}' order by f.kind`, bankId);
    const lent = await flows(alpha, 'interbank_lend');
    const borrowed = await flows(beta, 'interbank_borrow');
    expect(lent.map((f) => [f.kind, f.due_day, f.amount])).toEqual(borrowed.map((f) => [f.kind, f.due_day, f.amount]));
    expect(lent.every((f) => f.direction === 'in') && borrowed.every((f) => f.direction === 'out')).toBe(true);
    const [o] = await rows('select status, remaining::text as remaining from banker.market_orders where id = $1', orderId);
    expect(o).toMatchObject({ status: 'filled', remaining: '0.00' });
    expect((await verifyRoundBalance(sql, gameId)).ok).toBe(true);
    const news = await listNews(sql, alpha);
    expect(news.some((n) => n.text.includes('Бета'))).toBe(true);
  });

  test('частичное принятие уменьшает остаток заявки', async () => {
    const { ids } = await makeGame();
    const orderId = ((await offer(ids[0], 10)) as { orderId: string }).orderId;
    expect(await takeOrder(sql, { bankId: ids[1], orderId, amount: BN(4), idempotencyKey: randomUUID() })).toMatchObject({ status: 'applied' });
    const [o] = await rows('select status, remaining::text as remaining from banker.market_orders where id = $1', orderId);
    expect(o).toMatchObject({ status: 'open', remaining: BN(6).toFixed(2) });
  });

  test('две одновременные попытки принять одну заявку целиком: проведена одна, деньги не задвоены', async () => {
    const { gameId, ids } = await makeGame();
    const orderId = ((await offer(ids[0], 10)) as { orderId: string }).orderId;
    const a0 = await cash(ids[0]);
    const results = await Promise.all([
      takeOrder(sql, { bankId: ids[1], orderId, amount: BN(10), idempotencyKey: randomUUID() }),
      takeOrder(sql, { bankId: ids[2], orderId, amount: BN(10), idempotencyKey: randomUUID() }),
    ]);
    expect(results.filter((r) => 'status' in r)).toHaveLength(1);
    const lost = results.find((r) => 'blockers' in r) as { blockers: { code: string }[] };
    expect(lost.blockers[0].code).toBe('order_closed');
    expect((await cash(ids[0])).eq(a0.minus(BN(10)))).toBe(true);
    expect((await verifyRoundBalance(sql, gameId)).ok).toBe(true);
  });

  test('встречные сделки в противоположном порядке банков идут параллельно без взаимной блокировки', async () => {
    const { gameId, ids } = await makeGame(['Альфа', 'Бета']);
    const oa = ((await offer(ids[0], 5)) as { orderId: string }).orderId;
    const ob = ((await offer(ids[1], 5)) as { orderId: string }).orderId;
    const timeout = new Promise<never>((_, rej) => setTimeout(() => rej(new Error('взаимная блокировка: сделки не завершились')), 15_000));
    const results = await Promise.race([
      Promise.all([
        takeOrder(sql, { bankId: ids[1], orderId: oa, amount: BN(5), idempotencyKey: randomUUID() }),
        takeOrder(sql, { bankId: ids[0], orderId: ob, amount: BN(5), idempotencyKey: randomUUID() }),
      ]),
      timeout,
    ]);
    expect(results.map((r) => ('status' in r ? r.status : 'rejected'))).toEqual(['applied', 'applied']);
    expect((await verifyRoundBalance(sql, gameId)).ok).toBe(true);
  }, 30_000);

  test('идемпотентность: повтор размещения и принятия с тем же ключом возвращает прежний результат', async () => {
    const { ids } = await makeGame();
    const key = randomUUID();
    const a = await placeOrder(sql, { bankId: ids[0], idempotencyKey: key, side: 'offer', amount: BN(10), rate: D('0.16'), termDays: 5 });
    const b = await placeOrder(sql, { bankId: ids[0], idempotencyKey: key, side: 'offer', amount: BN(10), rate: D('0.16'), termDays: 5 });
    expect((a as { orderId: string }).orderId).toBe((b as { orderId: string }).orderId);
    const [{ n }] = await rows('select count(*)::int as n from banker.market_orders where bank_id = $1', ids[0]);
    expect(n).toBe(1);
    const orderId = (a as { orderId: string }).orderId;
    const tkey = randomUUID();
    const r1 = await takeOrder(sql, { bankId: ids[1], orderId, amount: BN(10), idempotencyKey: tkey });
    const r2 = await takeOrder(sql, { bankId: ids[1], orderId, amount: BN(10), idempotencyKey: tkey });
    expect(r1).toMatchObject({ status: 'applied' });
    expect(r2).toMatchObject({ status: 'replayed' });
    const [{ d }] = await rows(`select count(*)::int as d from banker.deals where bank_id = $1 and kind = 'interbank_borrow'`, ids[1]);
    expect(d).toBe(1);
  });

  test('заявки: чужую снять нельзя, свою можно; снятую принять нельзя; плохая заявка — причины', async () => {
    const { ids } = await makeGame();
    const orderId = ((await offer(ids[0], 10)) as { orderId: string }).orderId;
    await expect(cancelOrder(sql, { bankId: ids[1], orderId })).rejects.toBeInstanceOf(GameStateError);
    await cancelOrder(sql, { bankId: ids[0], orderId });
    expect(await takeOrder(sql, { bankId: ids[1], orderId, amount: BN(10), idempotencyKey: randomUUID() })).toMatchObject({ blockers: [{ code: 'order_closed' }] });
    const bad = await placeOrder(sql, { bankId: ids[0], idempotencyKey: randomUUID(), side: 'offer', amount: BN(0.5), rate: D('0.16'), termDays: 5 });
    expect(bad).toMatchObject({ blockers: [{ code: 'bad_lot' }] });
  });

  test('доска: открытые заявки с названием банка и индикатором надёжности', async () => {
    const { gameId, ids } = await makeGame();
    await offer(ids[0], 10);
    await offer(ids[1], 5, 7);
    const list = await listOrders(sql, gameId);
    expect(list).toHaveLength(2);
    expect(list.map((o) => o.bankName).sort()).toEqual(['Альфа', 'Бета']);
    expect(list.every((o) => ['green', 'yellow', 'red'].includes(o.reliability))).toBe(true);
    expect(list.every((o) => o.status === 'open')).toBe(true);
  });

  test('событие «массовое снятие» меняет выбранные банки, пишет новости и запись о событии', async () => {
    const { gameId, ids } = await makeGame();
    const before = [await cash(ids[0]), await cash(ids[1])];
    const r = await triggerEvent(sql, gameId, { type: 'mass_withdrawal', share: D('0.1'), bankIds: [ids[0]] });
    expect(r.newsCount).toBeGreaterThan(0);
    expect((await cash(ids[0])).lt(before[0])).toBe(true);
    expect((await cash(ids[1])).eq(before[1])).toBe(true);
    const news = await listNews(sql, ids[0]);
    expect(news.some((n) => n.kind === 'mass_withdrawal')).toBe(true);
    expect((await listNews(sql, ids[1])).some((n) => n.kind === 'mass_withdrawal')).toBe(false);
    const [{ n }] = await rows('select count(*)::int as n from banker.events where game_id = $1', gameId);
    expect(n).toBe(1);
    expect((await verifyRoundBalance(sql, gameId)).ok).toBe(true);
  });

  test('события рынка сохраняются: курс, ставки, кризис, дефолт заёмщика', async () => {
    const { gameId } = await makeGame();
    await triggerEvent(sql, gameId, { type: 'fx_change', newRate: D('12600') });
    await triggerEvent(sql, gameId, { type: 'rate_hike', deltaRate: D('0.02') });
    await triggerEvent(sql, gameId, { type: 'borrower_default', borrowerId: 'b05' });
    await triggerEvent(sql, gameId, { type: 'crisis', severity: 3 });
    const ctx = await loadGame(sql, gameId);
    expect(ctx.fxRate.eq(12600)).toBe(true);
    expect(ctx.market.baseShift.eq('0.05')).toBe(true); // +2 п.п. ставки и +3 п.п. кризис
    expect(ctx.market.crisis).toBe(true);
    expect(ctx.market.depositCapacityFactor.eq('0.4')).toBe(true);
    expect(ctx.borrowers.find((b) => b.id === 'b05')!.demandLimit.isZero()).toBe(true);
    expect((await verifyRoundBalance(sql, gameId)).ok).toBe(true);
    const [{ n }] = await rows('select count(*)::int as n from banker.events where game_id = $1', gameId);
    expect(n).toBe(4);
  });

  test('события в черновике и завершённой игре недоступны', async () => {
    const { gameId } = await makeGame(['Альфа'], false);
    await expect(triggerEvent(sql, gameId, { type: 'rate_hike', deltaRate: D('0.01') })).rejects.toBeInstanceOf(GameStateError);
  });

  test('новости: свои и общие, с фильтром «после номера»', async () => {
    const { gameId, ids } = await makeGame();
    await triggerEvent(sql, gameId, { type: 'fx_change', newRate: D('12100') });
    const all = await listNews(sql, ids[0]);
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((n) => n.bankId === null || n.bankId === ids[0])).toBe(true);
    const last = Math.max(...all.map((n) => n.id));
    expect(await listNews(sql, ids[0], last)).toEqual([]);
    await triggerEvent(sql, gameId, { type: 'rate_hike', deltaRate: D('0.01') });
    expect((await listNews(sql, ids[0], last)).length).toBeGreaterThan(0);
  });

  test('закрытие дня снимает открытые заявки банка с отозванной лицензией', async () => {
    const { gameId, ids } = await makeGame();
    await offer(ids[0], 10);
    await offer(ids[1], 10);
    await sql`update banker.banks set status = 'revoked', revoked_day = 1 where id = ${ids[0]}`;
    await closeDay(sql, gameId, 1);
    const open = await rows(`select bank_id from banker.market_orders where game_id = $1 and status = 'open'`, gameId);
    expect(open.map((o) => o.bank_id)).toEqual([ids[1]]);
    await advanceToDay(sql, gameId, 3);
  }, 60_000);
});
