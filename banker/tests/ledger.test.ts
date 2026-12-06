import { beforeEach, describe, expect, test } from 'vitest';
import { BN, D } from '../src/engine/money';
import {
  ACCOUNT_KIND, LedgerError, addDeal, addFlow, balanceOf, balanceSheet, cloneBank, createBank, drainPending,
  postEntry, profitBetween, touchDeal,
} from '../src/engine/ledger';
import type { BankState, Deal, GameContext } from '../src/engine/types';
import { makeBank, makeCtx, expectBalanced } from './helpers';

let ctx: GameContext;
let bank: BankState;
beforeEach(() => {
  ctx = makeCtx();
  bank = createBank(ctx, 'b1', 'Альфа');
});

const dealStub = (id: string): Deal => ({
  id, bankId: 'b1', kind: 'deposit_corp', side: 'liability', counterpartyId: 'market', principal: BN(10), fxUsd: null,
  rate: D('0.16'), startDay: 1, maturityDay: 21, interestMode: 'interest_day', accrued: D(0), paid: D(0),
  accrualThrough: 0, status: 'active', carrying: BN(10), meta: { provision: BN(1), lots: [{ lotId: 'x', face: BN(2) }] },
});

describe('ledger', () => {
  test('проводка с нулевой суммой принимается и меняет остатки', () => {
    postEntry(bank, { day: 1, kind: 'raise', memo: 'm', lines: [{ account: 'CASH', amount: BN(100) }, { account: 'DEPOSITS_CORP', amount: BN(-100) }] }, ctx);
    expect(balanceOf(bank, 'CASH').eq(BN(100))).toBe(true);
    expect(balanceOf(bank, 'DEPOSITS_CORP').eq(BN(100))).toBe(true);
    expect(balanceSheet(bank).diff.isZero()).toBe(true);
    expect(bank.pending.entries).toHaveLength(1);
  });

  test('несбалансированная проводка отклоняется и ничего не меняет', () => {
    expect(() => postEntry(bank, { day: 1, kind: 'x', memo: '', lines: [{ account: 'CASH', amount: BN(1) }] }, ctx)).toThrow(LedgerError);
    expect(bank.entries).toHaveLength(0);
  });

  test('сумма с долями тийина отклоняется', () => {
    expect(() => postEntry(bank, { day: 1, kind: 'x', memo: '', lines: [{ account: 'CASH', amount: D('0.001') }, { account: 'CAPITAL_PAID', amount: D('-0.001') }] }, ctx)).toThrow(LedgerError);
  });

  test('нулевые строки отбрасываются, пустая проводка не записывается', () => {
    const e = postEntry(bank, { day: 1, kind: 'x', memo: '', lines: [{ account: 'CASH', amount: D(0) }, { account: 'INC_FEES', amount: D(0) }] }, ctx);
    expect(e).toBeNull();
    expect(bank.entries).toHaveLength(0);
  });

  test('естественный знак: пассивы, капитал и доходы положительны по кредиту, расходы и активы — по дебету', () => {
    postEntry(bank, { day: 1, kind: 'cap', memo: '', lines: [{ account: 'CASH', amount: BN(50) }, { account: 'CAPITAL_PAID', amount: BN(-50) }] }, ctx);
    postEntry(bank, { day: 2, kind: 'fee', memo: '', lines: [{ account: 'CASH', amount: BN(3) }, { account: 'INC_FEES', amount: BN(-3) }] }, ctx);
    postEntry(bank, { day: 2, kind: 'opex', memo: '', lines: [{ account: 'EXP_OPEX', amount: BN(1) }, { account: 'CASH', amount: BN(-1) }] }, ctx);
    expect(balanceOf(bank, 'CAPITAL_PAID').eq(BN(50))).toBe(true);
    expect(balanceOf(bank, 'INC_FEES').eq(BN(3))).toBe(true);
    expect(balanceOf(bank, 'EXP_OPEX').eq(BN(1))).toBe(true);
    expect(balanceOf(bank, 'CASH').eq(BN(52))).toBe(true);
    const bs = balanceSheet(bank);
    expect(bs.assets.eq(BN(52))).toBe(true);
    expect(bs.equity.eq(BN(50))).toBe(true);
    expect(bs.profit.eq(BN(2))).toBe(true);
    expect(bs.diff.isZero()).toBe(true);
  });

  test('резерв под потери — вычитаемая статья активов', () => {
    postEntry(bank, { day: 1, kind: 'prov', memo: '', lines: [{ account: 'EXP_CREDIT_LOSS', amount: BN(1) }, { account: 'LOAN_LOSS_RESERVE', amount: BN(-1) }] }, ctx);
    expect(ACCOUNT_KIND.LOAN_LOSS_RESERVE).toBe('asset');
    expect(balanceOf(bank, 'LOAN_LOSS_RESERVE').eq(BN(-1))).toBe(true);
    expect(balanceSheet(bank).assets.eq(BN(-1))).toBe(true);
    expect(balanceSheet(bank).diff.isZero()).toBe(true);
  });

  test('прибыль за период = доходы − расходы по дням', () => {
    postEntry(bank, { day: 1, kind: 'cap', memo: '', lines: [{ account: 'CASH', amount: BN(10) }, { account: 'CAPITAL_PAID', amount: BN(-10) }] }, ctx);
    postEntry(bank, { day: 2, kind: 'fee', memo: '', lines: [{ account: 'CASH', amount: BN(3) }, { account: 'INC_FEES', amount: BN(-3) }] }, ctx);
    postEntry(bank, { day: 3, kind: 'opex', memo: '', lines: [{ account: 'EXP_OPEX', amount: BN(1) }, { account: 'CASH', amount: BN(-1) }] }, ctx);
    expect(profitBetween(bank, 1, 2).eq(BN(3))).toBe(true);
    expect(profitBetween(bank, 3, 3).eq(BN(-1))).toBe(true);
    expect(profitBetween(bank, 1, 3).eq(BN(2))).toBe(true);
  });

  test('остатки обновляются после каждой новой проводки (кэш не залипает)', () => {
    const line = (a: bigint | number) => [{ account: 'CASH' as const, amount: BN(a as number) }, { account: 'CAPITAL_PAID' as const, amount: BN(-(a as number)) }];
    postEntry(bank, { day: 1, kind: 'a', memo: '', lines: line(1) }, ctx);
    expect(balanceOf(bank, 'CASH').eq(BN(1))).toBe(true);
    postEntry(bank, { day: 1, kind: 'b', memo: '', lines: line(2) }, ctx);
    expect(balanceOf(bank, 'CASH').eq(BN(3))).toBe(true);
  });

  test('id проводок берутся из ctx.newId', () => {
    const e = postEntry(bank, { day: 1, kind: 'a', memo: '', lines: [{ account: 'CASH', amount: BN(1) }, { account: 'CAPITAL_PAID', amount: BN(-1) }] }, ctx)!;
    expect(e.id).toBe('id-1');
    expect(e.bankId).toBe('b1');
  });
});

describe('состояние банка', () => {
  test('cloneBank не влияет на оригинал', () => {
    postEntry(bank, { day: 1, kind: 'a', memo: '', lines: [{ account: 'CASH', amount: BN(5) }, { account: 'CAPITAL_PAID', amount: BN(-5) }] }, ctx);
    const d = dealStub('d1');
    addDeal(bank, d);
    const copy = cloneBank(bank);
    copy.deals[0].principal = BN(99);
    (copy.deals[0].meta.lots as { face: unknown }[])[0].face = BN(77);
    postEntry(copy, { day: 2, kind: 'b', memo: '', lines: [{ account: 'CASH', amount: BN(1) }, { account: 'CAPITAL_PAID', amount: BN(-1) }] }, ctx);
    expect(bank.deals[0].principal.eq(BN(10))).toBe(true);
    expect((bank.deals[0].meta.lots as { face: { eq(x: unknown): boolean } }[])[0].face.eq(BN(2))).toBe(true);
    expect(balanceOf(bank, 'CASH').eq(BN(5))).toBe(true);
    expect(balanceOf(copy, 'CASH').eq(BN(6))).toBe(true);
    expect(bank.entries).toHaveLength(1);
    expect(copy.entries).toHaveLength(2);
  });

  test('pending клона ссылается на объекты клона', () => {
    addDeal(bank, dealStub('d1'));
    const copy = cloneBank(bank);
    expect(copy.pending.dealsNew[0]).toBe(copy.deals[0]);
    expect(copy.pending.dealsNew[0]).not.toBe(bank.deals[0]);
  });

  test('drainPending отдаёт накопленное и обнуляет', () => {
    postEntry(bank, { day: 1, kind: 'a', memo: '', lines: [{ account: 'CASH', amount: BN(5) }, { account: 'CAPITAL_PAID', amount: BN(-5) }] }, ctx);
    addDeal(bank, dealStub('d1'));
    addFlow(bank, { id: 'f1', bankId: 'b1', dealId: 'd1', dueDay: 21, kind: 'principal', direction: 'out', amount: BN(10), status: 'scheduled', memo: '', paidDay: null });
    const p = drainPending(bank);
    expect(p.entries).toHaveLength(1);
    expect(p.dealsNew).toHaveLength(1);
    expect(p.flowsNew).toHaveLength(1);
    expect(bank.pending.entries).toHaveLength(0);
    expect(bank.pending.dealsNew).toHaveLength(0);
    expect(bank.entries).toHaveLength(1);
  });

  test('touchDeal не дублирует новую сделку в изменённых', () => {
    const d = dealStub('d1');
    addDeal(bank, d);
    touchDeal(bank, d);
    expect(bank.pending.dealsTouched.has('d1')).toBe(false);
    drainPending(bank);
    touchDeal(bank, d);
    expect(bank.pending.dealsTouched.has('d1')).toBe(true);
  });
});

describe('helpers', () => {
  test('makeBank задаёт ровно указанные деньги и сходится', () => {
    const b = makeBank(ctx, { cash: BN(20) });
    expect(balanceOf(b, 'CASH').eq(BN(20))).toBe(true);
    expect(b.pending.entries).toHaveLength(0);
    expectBalanced(b);
  });
});
