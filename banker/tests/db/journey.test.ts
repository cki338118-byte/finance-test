import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { BN, D } from '../../src/engine/money';
import { balanceOf } from '../../src/engine/ledger';
import { maxBorrowerRate } from '../../src/engine/assets';
import { loadBank, loadGame } from '../../src/server/persistence';
import {
  addBank, advanceToDay, commitOp, createGame, placeOrder, previewOp, startGame, takeOrder, triggerEvent, verifyRoundBalance,
} from '../../src/server/service';
import { closeDb, freshDb, TEST_DATABASE_URL, type Sql } from './setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

maybe('первый день студента: операции с суммами из ТЗ на настоящей базе', () => {
  let sql: Sql;
  beforeAll(async () => { sql = await freshDb(); });
  afterAll(async () => { await closeDb(sql); });

  test('привлечь 200 млрд, выдать кредит 100 млрд, межбанк 50 млрд, затем неделя игры — всё проводится, баланс сходится', async () => {
    const { gameId } = await createGame(sql, { name: 'Занятие', seed: 11 });
    const a = (await addBank(sql, gameId, { name: 'Альфа', passwordHash: 'x' })).bankId;
    const b = (await addBank(sql, gameId, { name: 'Бета', passwordHash: 'x' })).bankId;
    await startGame(sql, gameId);
    const ctx = await loadGame(sql, gameId);

    // 1. привлечь 200 млрд на 30 дней: предпросмотр → подтверждение
    const raise = { type: 'raise' as const, instrument: 'deposit_corp' as const, amount: BN(200), termDays: 30 };
    const preview = await previewOp(sql, a, raise);
    expect(preview.ok, preview.blockers.map((x) => x.message).join('; ')).toBe(true);
    expect(preview.headline).toContain('Вы привлечёте 200 млрд сумов на 30 дней');
    expect(await commitOp(sql, { bankId: a, idempotencyKey: randomUUID(), input: raise, expectedHash: preview.termsHash })).toMatchObject({ status: 'applied' });

    // 2. выдать кредит 100 млрд заёмщику B по рыночной ставке
    const br = ctx.borrowers.find((x) => x.rating === 'B' && x.loanTypes.includes('corporate'))!;
    const loan = { type: 'loan' as const, loanType: 'corporate', borrowerId: br.id, amount: BN(100), rate: maxBorrowerRate(br, ctx), termDays: 30, collateral: 'none', paymentMode: 'at_maturity' as const };
    const lp = await previewOp(sql, a, loan);
    expect(lp.ok, lp.blockers.map((x) => x.message).join('; ')).toBe(true);
    expect(await commitOp(sql, { bankId: a, idempotencyKey: randomUUID(), input: loan })).toMatchObject({ status: 'applied' });

    // 3. межбанк: Альфа предлагает 50 млрд, Бета берёт
    const placed = await placeOrder(sql, { bankId: a, idempotencyKey: randomUUID(), side: 'offer', amount: BN(50), rate: D('0.16'), termDays: 10 });
    expect(placed).toHaveProperty('orderId');
    expect(await takeOrder(sql, { bankId: b, orderId: (placed as { orderId: string }).orderId, amount: BN(50), idempotencyKey: randomUUID() })).toMatchObject({ status: 'applied' });

    // 4. Бета привлекает 100 млрд розничных депозитов
    const retail = { type: 'raise' as const, instrument: 'deposit_retail' as const, amount: BN(100), termDays: 21 };
    expect(await commitOp(sql, { bankId: b, idempotencyKey: randomUUID(), input: retail })).toMatchObject({ status: 'applied' });

    // 5. неделя игры и событие
    await advanceToDay(sql, gameId, 8);
    await triggerEvent(sql, gameId, { type: 'rate_hike', deltaRate: D('0.01') });
    expect((await verifyRoundBalance(sql, gameId)).ok).toBe(true);
    expect(balanceOf(await loadBank(sql, a), 'CASH').gt(0)).toBe(true);
  }, 120_000);

  test('абсурдная сумма в заявке — понятный отказ, а не ошибка базы', async () => {
    const { gameId } = await createGame(sql, { name: 'Занятие 2', seed: 12 });
    const a = (await addBank(sql, gameId, { name: 'Альфа', passwordHash: 'x' })).bankId;
    await startGame(sql, gameId);
    const r = await placeOrder(sql, { bankId: a, idempotencyKey: randomUUID(), side: 'offer', amount: D('1e30'), rate: D('0.16'), termDays: 5 });
    expect(r).toMatchObject({ blockers: [{ code: 'bad_amount' }] });
    const op = await commitOp(sql, { bankId: a, idempotencyKey: randomUUID(), input: { type: 'raise', instrument: 'deposit_corp', amount: D('1e30'), termDays: 30 } });
    expect(op).toMatchObject({ status: 'rejected', blockers: [{ code: 'bad_amount' }] });
  });
});
