import { beforeEach, describe, expect, test } from 'vitest';
import { BN, D } from '../src/engine/money';
import { interestForDays } from '../src/engine/interest';
import { openLiability } from '../src/engine/deals';
import { openLoan } from '../src/engine/assets';
import { balanceOf } from '../src/engine/ledger';
import { closeDayForGame } from '../src/engine/day';
import { acceptOrder, bestRate, reliability, validateOrder, type MarketOrder } from '../src/engine/market';
import type { BankState, Borrower, GameContext } from '../src/engine/types';
import { expectBalanced, makeBank, makeCtx, testConfig } from './helpers';

const borrower: Borrower = { id: 'br1', name: 'Агро-Юг', sector: 'торговля', rating: 'B', demandLimit: BN(1000), collaterals: ['none'], loanTypes: ['corporate'], maxRateBase: D('0.30') };
const zeroFine = { fine: { fixed: '0', pct: '0' } };
const noNormFines = { reserve: zeroFine, car: zeroFine, lcr: zeroFine, nsfr: zeroFine, hqla: zeroFine, largeExposure: zeroFine };

let ctx: GameContext;
let a: BankState;
let b: BankState;
const order = (over: Partial<MarketOrder> = {}): MarketOrder => ({
  id: 'o1', gameId: 'g1', bankId: 'b1', side: 'offer', amount: BN(10), remaining: BN(10), rate: D('0.16'), termDays: 5, status: 'open', createdDay: 1, ...over,
});

beforeEach(() => {
  ctx = makeCtx({ borrowers: [borrower], config: testConfig({ norms: noNormFines }) });
  a = makeBank(ctx, { id: 'b1', name: 'Альфа', cash: BN(100) });
  b = makeBank(ctx, { id: 'b2', name: 'Бета', cash: BN(20) });
});

describe('принятие заявки', () => {
  test('предложение (offer): владелец — кредитор, принимающий — заёмщик; сделки зеркальны', () => {
    const r = acceptOrder(order(), b, a, ctx, BN(10));
    expect(r.ok).toBe(true);
    expect(balanceOf(a, 'CASH').eq(BN(90))).toBe(true);
    expect(balanceOf(b, 'CASH').eq(BN(30))).toBe(true);
    const lent = a.deals.find((d) => d.kind === 'interbank_lend')!;
    const borrowed = b.deals.find((d) => d.kind === 'interbank_borrow')!;
    expect(lent.counterpartyId).toBe('b2');
    expect(borrowed.counterpartyId).toBe('b1');
    expect(lent.meta.pairId).toBe(borrowed.id);
    expect(borrowed.meta.pairId).toBe(lent.id);
    const interest = interestForDays(BN(10), D('0.16'), 5);
    const flowsA = a.flows.filter((f) => f.dealId === lent.id).map((f) => [f.kind, f.dueDay, f.direction, f.amount.toFixed(2)]).sort();
    const flowsB = b.flows.filter((f) => f.dealId === borrowed.id).map((f) => [f.kind, f.dueDay, f.direction === 'in' ? 'out' : 'in', f.amount.toFixed(2)]).sort();
    expect(flowsA).toEqual(flowsB);
    expect(flowsA).toEqual([['interest', 5, 'in', interest.toFixed(2)], ['principal', 5, 'in', BN(10).toFixed(2)]]);
    if (r.ok) {
      expect(r.order.remaining.isZero()).toBe(true);
      expect(r.order.status).toBe('filled');
    }
    expectBalanced(a);
    expectBalanced(b);
  });

  test('запрос (request): владелец просит деньги, принимающий даёт в долг', () => {
    const r = acceptOrder(order({ id: 'o2', bankId: 'b2', side: 'request', amount: BN(8), remaining: BN(8) }), a, b, ctx, BN(8));
    expect(r.ok).toBe(true);
    expect(balanceOf(a, 'CASH').eq(BN(92))).toBe(true);
    expect(balanceOf(b, 'CASH').eq(BN(28))).toBe(true);
    expect(a.deals.some((d) => d.kind === 'interbank_lend' && d.counterpartyId === 'b2')).toBe(true);
    expect(b.deals.some((d) => d.kind === 'interbank_borrow' && d.counterpartyId === 'b1')).toBe(true);
  });

  test('частичное принятие: остаток заявки уменьшается и остаётся открытым, остаток закрывает заявку', () => {
    const r1 = acceptOrder(order(), b, a, ctx, BN(4));
    expect(r1.ok).toBe(true);
    const o2 = (r1 as { order: MarketOrder }).order;
    expect(o2.remaining.eq(BN(6))).toBe(true);
    expect(o2.status).toBe('open');
    const r2 = acceptOrder(o2, b, a, ctx, BN(6));
    expect((r2 as { order: MarketOrder }).order.status).toBe('filled');
    expect(a.deals.filter((d) => d.kind === 'interbank_lend')).toHaveLength(2);
  });

  test('минимальный лот 1 млрд, но остаток меньше лота принять можно', () => {
    expect(acceptOrder(order(), b, a, ctx, BN(0.5))).toMatchObject({ ok: false, blockers: [{ code: 'bad_lot' }] });
    const small = order({ remaining: BN(0.5) });
    expect(acceptOrder(small, b, a, ctx, BN(0.5)).ok).toBe(true);
  });

  test('отказы не меняют ни один из банков', () => {
    const entriesA = a.entries.length;
    const entriesB = b.entries.length;
    const cases: [string, ReturnType<typeof acceptOrder>][] = [
      ['own_order', acceptOrder(order(), a, a, ctx, BN(5))],
      ['no_cash', acceptOrder(order({ id: 'o3', bankId: 'b1', side: 'request', amount: BN(50), remaining: BN(50) }), b, a, ctx, BN(50))],
      ['order_closed', acceptOrder(order({ status: 'filled' }), b, a, ctx, BN(5))],
      ['amount_too_big', acceptOrder(order(), b, a, ctx, BN(11))],
      ['bad_amount', acceptOrder(order(), b, a, ctx, D('-1'))],
    ];
    for (const [code, r] of cases) {
      expect(r.ok, code).toBe(false);
      expect((r as { blockers: { code: string }[] }).blockers[0].code, code).toBe(code);
    }
    expect(a.entries.length).toBe(entriesA);
    expect(b.entries.length).toBe(entriesB);
    expect(a.deals).toHaveLength(0);
    expect(b.deals).toHaveLength(0);
  });

  test('игра на паузе и отозванная лицензия блокируют сделку', () => {
    expect(acceptOrder(order(), b, a, { ...ctx, status: 'paused' }, BN(5))).toMatchObject({ ok: false, blockers: [{ code: 'game_not_running' }] });
    b.status = 'revoked';
    expect(acceptOrder(order(), b, a, ctx, BN(5))).toMatchObject({ ok: false, blockers: [{ code: 'bank_revoked' }] });
    b.status = 'active';
    a.status = 'revoked';
    expect(acceptOrder(order(), b, a, ctx, BN(5))).toMatchObject({ ok: false, blockers: [{ code: 'counterparty_revoked' }] });
  });
});

describe('нормативы в режиме «запрещено» действуют и на межбанке', () => {
  const forbidCtx = () => makeCtx({ borrowers: [borrower], config: testConfig({ norms: { ...noNormFines, lcr: { mode: 'forbid', fine: { fixed: '0', pct: '0' } } } }) });
  const outflow = (bank: BankState, amount: number) =>
    bank.flows.push({ id: `o-${bank.id}`, bankId: bank.id, dealId: null, dueDay: 10, kind: 'principal', direction: 'out', amount: BN(amount), status: 'scheduled', memo: 'тест', paidDay: null });

  test('кредитор не может выдать заём, после которого нарушил бы запрещённый норматив; оба банка не меняются', () => {
    const c = forbidCtx();
    const lender = makeBank(c, { id: 'b1', name: 'Альфа', cash: BN(100) });
    const borrowerBank = makeBank(c, { id: 'b2', name: 'Бета', cash: BN(20) });
    outflow(lender, 80); // LCR кредитора 100 / 80 = 1,25 — выполнен; после займа 50 млрд — 0,625
    const o = order({ bankId: 'b1', side: 'offer', amount: BN(50), remaining: BN(50) });
    const entries = [lender.entries.length, borrowerBank.entries.length];
    const r = acceptOrder(o, borrowerBank, lender, c, BN(50));
    expect(r).toMatchObject({ ok: false, blockers: [{ code: 'norm_forbidden' }] });
    expect([lender.entries.length, borrowerBank.entries.length]).toEqual(entries);
    expect(lender.deals).toHaveLength(0);
    expect(borrowerBank.deals).toHaveLength(0);
  });

  test('заёмщик тоже не может нарушить запрещённый норматив новым долгом (отток растёт на заём и проценты, а деньги — только на заём)', () => {
    const c = forbidCtx();
    const lender = makeBank(c, { id: 'b1', name: 'Альфа', cash: BN(1000) });
    const taker = makeBank(c, { id: 'b2', name: 'Бета', cash: BN(10) });
    outflow(taker, 9.99); // LCR заёмщика 10 / 9,99 — выполнен с запасом 0,1%
    const o = order({ bankId: 'b1', side: 'offer', amount: BN(10), remaining: BN(10), termDays: 5 });
    const entries = [lender.entries.length, taker.entries.length];
    const r = acceptOrder(o, taker, lender, c, BN(10)); // после займа: 20 / (9,99 + 10 + проценты 0,22) ≈ 0,99
    expect(r).toMatchObject({ ok: false, blockers: [{ code: 'norm_forbidden' }] });
    expect((r as { blockers: { message: string }[] }).blockers[0].message).toContain('Бета');
    expect([lender.entries.length, taker.entries.length]).toEqual(entries);
  });

  test('если норматив не нарушается — сделка проходит и в режиме «запрещено»', () => {
    const c = forbidCtx();
    const lender = makeBank(c, { id: 'b1', name: 'Альфа', cash: BN(100) });
    const taker = makeBank(c, { id: 'b2', name: 'Бета', cash: BN(20) });
    expect(acceptOrder(order({ bankId: 'b1', amount: BN(10), remaining: BN(10) }), taker, lender, c, BN(10)).ok).toBe(true);
  });
});

describe('размещение заявки', () => {
  const place = (over: Record<string, unknown> = {}) => ({ side: 'offer' as const, amount: BN(10), rate: D('0.16'), termDays: 5, ...over });

  test('корректная заявка проходит', () => {
    expect(validateOrder(a, ctx, place())).toEqual([]);
    expect(validateOrder(a, ctx, place({ side: 'request' }))).toEqual([]);
  });

  test('некорректные сумма, ставка и срок → понятные причины', () => {
    expect(validateOrder(a, ctx, place({ amount: D(0) }))[0].code).toBe('bad_amount');
    expect(validateOrder(a, ctx, place({ amount: BN(0.5) }))[0].code).toBe('bad_lot');
    expect(validateOrder(a, ctx, place({ rate: D(0) }))[0].code).toBe('bad_rate');
    expect(validateOrder(a, ctx, place({ rate: D(1) }))[0].code).toBe('bad_rate');
    expect(validateOrder(a, ctx, place({ termDays: 0 }))[0].code).toBe('bad_term');
    expect(validateOrder(a, ctx, place({ termDays: 31 }))[0].code).toBe('bad_term');
  });

  test('игра не идёт или лицензия отозвана', () => {
    expect(validateOrder(a, { ...ctx, status: 'paused' }, place())[0].code).toBe('game_not_running');
    a.status = 'revoked';
    expect(validateOrder(a, ctx, place())[0].code).toBe('bank_revoked');
  });
});

describe('доска и надёжность', () => {
  test('лучшая ставка для заёмщика — самая низкая среди предложений на тот же срок', () => {
    const orders = [
      order({ id: '1', rate: D('0.17') }), order({ id: '2', rate: D('0.155') }), order({ id: '3', rate: D('0.15'), termDays: 7 }),
      order({ id: '4', rate: D('0.14'), status: 'cancelled' }), order({ id: '5', side: 'request', rate: D('0.20') }),
    ];
    expect(bestRate(orders, 'offer', 5)!.eq('0.155')).toBe(true);
    expect(bestRate(orders, 'offer', 3)).toBeNull();
    expect(bestRate(orders, 'request', 5)!.eq('0.20')).toBe(true);
  });

  test('надёжность: 0 нарушений — зелёный, 1 — жёлтый, 2+ — красный, отозвана — красный', () => {
    const c = makeCtx({ borrowers: [borrower], config: testConfig() });
    const ok = makeBank(c, { id: 'ok', cash: BN(100) });
    expect(reliability(ok, c)).toBe('green');
    const bad = makeBank(c, { id: 'bad', cash: BN(30) });
    openLiability(bad, c, { kind: 'deposit_retail', amount: BN(1000), rate: D('0.16'), termDays: 60 });
    openLoan(bad, c, { borrowerId: 'br1', loanType: 'corporate', amount: BN(1000), rate: D('0.22'), termDays: 60, collateral: 'none', paymentMode: 'at_maturity', rating: 'B' });
    expect(['yellow', 'red']).toContain(reliability(bad, c));
    ok.status = 'revoked';
    expect(reliability(ok, c)).toBe('red');
  });
});

describe('жизнь сделки до возврата', () => {
  test('через 5 дней кредитор получает основной долг и проценты, заёмщик платит, баланс сходится', () => {
    acceptOrder(order(), b, a, ctx, BN(10));
    const interest = interestForDays(BN(10), D('0.16'), 5);
    for (let day = 1; day <= 5; day++) {
      ctx.day = day;
      closeDayForGame([a, b], ctx);
      expectBalanced(a);
      expectBalanced(b);
    }
    expect(balanceOf(a, 'CASH').eq(BN(100).plus(interest))).toBe(true);
    expect(balanceOf(b, 'CASH').eq(BN(20).minus(interest))).toBe(true);
    expect(balanceOf(a, 'INTERBANK_ASSET').isZero()).toBe(true);
    expect(balanceOf(b, 'INTERBANK_LIAB').isZero()).toBe(true);
    expect(balanceOf(a, 'INC_INTERBANK').eq(interest)).toBe(true);
    expect(balanceOf(b, 'EXP_INTERBANK_INTEREST').eq(interest)).toBe(true);
  });
});
