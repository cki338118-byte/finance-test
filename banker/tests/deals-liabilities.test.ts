import { beforeEach, describe, expect, test } from 'vitest';
import { BN, D } from '../src/engine/money';
import { interestForDays } from '../src/engine/interest';
import { addDeal, balanceOf } from '../src/engine/ledger';
import {
  accrueDeal, isInterestDay, nextInterestDay, openLiability, projectedInterestFlow, settleFlow,
} from '../src/engine/deals';
import { reconcile } from '../src/engine/reconcile';
import type { BankState, CashFlow, Deal, GameContext } from '../src/engine/types';
import { expectBalanced, makeBank, makeCtx } from './helpers';

let ctx: GameContext;
let bank: BankState;
beforeEach(() => {
  ctx = makeCtx();
  bank = makeBank(ctx, { cash: BN(20) });
});

const flowsOf = (d: Deal): CashFlow[] =>
  bank.flows.filter((f) => f.dealId === d.id).sort((a, b) => a.dueDay - b.dueDay || a.kind.localeCompare(b.kind));
const brief = (fs: CashFlow[]) => fs.map((f) => [f.kind, f.dueDay, f.direction, f.amount.toFixed(2)]);

describe('день процентов', () => {
  test('дни 25, 55, 85 — дни процентов', () => {
    for (const d of [25, 55, 85]) expect(isInterestDay(d, ctx.config)).toBe(true);
    for (const d of [1, 24, 26, 30, 31]) expect(isInterestDay(d, ctx.config)).toBe(false);
  });
  test('ближайший день процентов не раньше заданного', () => {
    expect(nextInterestDay(21, ctx.config)).toBe(25);
    expect(nextInterestDay(25, ctx.config)).toBe(25);
    expect(nextInterestDay(26, ctx.config)).toBe(55);
  });
});

describe('открытие обязательства и график', () => {
  test('депозит 100 млрд на 21 день: основной долг 21-го, проценты 25-го', () => {
    const d = openLiability(bank, ctx, { kind: 'deposit_corp', amount: BN(100), rate: D('0.16'), termDays: 21 });
    expect(d.startDay).toBe(1);
    expect(d.maturityDay).toBe(21);
    expect(brief(flowsOf(d))).toEqual([
      ['principal', 21, 'out', '100000000000.00'],
      ['interest', 25, 'out', '920547945.21'],
    ]);
    expect(balanceOf(bank, 'CASH').eq(BN(120))).toBe(true);
    expect(balanceOf(bank, 'DEPOSITS_CORP').eq(BN(100))).toBe(true);
    expectBalanced(bank);
  });

  test('30 дней под 18%: проценты двумя платежами (25-го и 55-го), сумма = полные проценты', () => {
    const d = openLiability(bank, ctx, { kind: 'deposit_corp', amount: BN(100), rate: D('0.18'), termDays: 30 });
    const interest = flowsOf(d).filter((f) => f.kind === 'interest');
    expect(interest.map((f) => [f.dueDay, f.amount.toFixed(2)])).toEqual([[25, '1232876712.33'], [55, '246575342.46']]);
    const total = interest.reduce((s, f) => s.plus(f.amount), D(0));
    expect(total.eq(interestForDays(BN(100), D('0.18'), 30))).toBe(true);
    expect(flowsOf(d).find((f) => f.kind === 'principal')!.dueDay).toBe(30);
  });

  test('межбанк на 5 дней: проценты вместе с основной суммой в день 5', () => {
    const d = openLiability(bank, ctx, { kind: 'interbank_borrow', amount: BN(50), rate: D('0.16'), termDays: 5 });
    expect(d.interestMode).toBe('at_maturity');
    expect(brief(flowsOf(d))).toEqual([
      ['interest', 5, 'out', '109589041.10'],
      ['principal', 5, 'out', '50000000000.00'],
    ]);
  });

  test('РЕПО и аварийный кредит по умолчанию платят проценты в конце', () => {
    expect(openLiability(bank, ctx, { kind: 'repo', amount: BN(10), rate: D('0.15'), termDays: 6 }).interestMode).toBe('at_maturity');
    expect(openLiability(bank, ctx, { kind: 'emergency', amount: BN(1), rate: D('0.3'), termDays: 1, counterpartyId: 'regulator' }).interestMode).toBe('at_maturity');
  });

  test('текущий счёт без срока: проценты в каждый день процентов до горизонта игры', () => {
    const d = openLiability(bank, ctx, { kind: 'current_account', amount: BN(10), rate: D('0.03'), termDays: null });
    expect(d.maturityDay).toBeNull();
    const fl = flowsOf(d);
    expect(fl.every((f) => f.kind === 'interest')).toBe(true);
    expect(fl.map((f) => f.dueDay)).toEqual([25, 55]);
    expect(fl[0].amount.eq(interestForDays(BN(10), D('0.03'), 25))).toBe(true);
    expect(fl[1].amount.eq(interestForDays(BN(10), D('0.03'), 55).minus(fl[0].amount))).toBe(true);
  });

  test('валютный депозит хранит сумму в долларах', () => {
    const d = openLiability(bank, ctx, { kind: 'deposit_retail', amount: BN(12), rate: D('0.05'), termDays: 30, fxUsd: D('1000000') });
    expect(d.fxUsd!.eq(1000000)).toBe(true);
  });
});

describe('начисление и платежи', () => {
  let d: Deal;
  beforeEach(() => {
    d = openLiability(bank, ctx, { kind: 'deposit_corp', amount: BN(100), rate: D('0.16'), termDays: 21 });
  });

  test('сумма начислений за срок равна платежу процентов копейка в копейку; после срока не начисляется', () => {
    for (let day = 1; day <= 21; day++) accrueDeal(bank, ctx, d, day);
    expect(d.accrued.toFixed(2)).toBe('920547945.21');
    expect(balanceOf(bank, 'ACCRUED_PAYABLE').toFixed(2)).toBe('920547945.21');
    expect(balanceOf(bank, 'EXP_DEPOSIT_INTEREST').toFixed(2)).toBe('920547945.21');
    expect(accrueDeal(bank, ctx, d, 22).isZero()).toBe(true);
    expect(d.accrued.toFixed(2)).toBe('920547945.21');
    expectBalanced(bank);
  });

  test('повторное начисление за тот же день ничего не добавляет', () => {
    accrueDeal(bank, ctx, d, 1);
    const after = d.accrued;
    expect(accrueDeal(bank, ctx, d, 1).isZero()).toBe(true);
    expect(d.accrued.eq(after)).toBe(true);
  });

  test('возврат основной суммы закрывает сделку, платёж процентов 25-го гасит начисленное', () => {
    for (let day = 1; day <= 21; day++) accrueDeal(bank, ctx, d, day);
    const [principal, interest] = flowsOf(d);
    ctx.day = 21;
    settleFlow(bank, ctx, principal);
    expect(d.status).toBe('repaid');
    expect(balanceOf(bank, 'DEPOSITS_CORP').isZero()).toBe(true);
    expect(balanceOf(bank, 'CASH').eq(BN(20))).toBe(true);
    expect(reconcile(bank).ok).toBe(true);
    ctx.day = 25;
    settleFlow(bank, ctx, interest);
    expect(balanceOf(bank, 'ACCRUED_PAYABLE').isZero()).toBe(true);
    expect(d.paid.toFixed(2)).toBe('920547945.21');
    expect(balanceOf(bank, 'CASH').toFixed(2)).toBe('19079452054.79');
    expect(interest.status).toBe('paid');
    expect(interest.paidDay).toBe(25);
    expectBalanced(bank);
  });

  test('повторное проведение платежа ничего не списывает второй раз', () => {
    for (let day = 1; day <= 21; day++) accrueDeal(bank, ctx, d, day);
    const [principal] = flowsOf(d);
    settleFlow(bank, ctx, principal);
    const cash = balanceOf(bank, 'CASH');
    const entries = bank.entries.length;
    settleFlow(bank, ctx, principal);
    expect(balanceOf(bank, 'CASH').eq(cash)).toBe(true);
    expect(bank.entries.length).toBe(entries);
  });

  test('платёж процентов использует фактически начисленное и обновляет сумму потока', () => {
    for (let day = 1; day <= 21; day++) accrueDeal(bank, ctx, d, day);
    const interest = flowsOf(d)[1];
    interest.amount = D(1); // устаревшая оценка в календаре
    settleFlow(bank, ctx, interest);
    expect(interest.amount.toFixed(2)).toBe('920547945.21');
  });

  test('projectedInterestFlow совпадает с запланированными потоками процентов', () => {
    const d30 = openLiability(bank, ctx, { kind: 'deposit_retail', amount: BN(100), rate: D('0.18'), termDays: 30 });
    for (const f of flowsOf(d30).filter((x) => x.kind === 'interest')) {
      expect(projectedInterestFlow(d30, f.dueDay, ctx).eq(f.amount)).toBe(true);
    }
    const cur = openLiability(bank, ctx, { kind: 'current_account', amount: BN(10), rate: D('0.03'), termDays: null });
    for (const f of flowsOf(cur)) expect(projectedInterestFlow(cur, f.dueDay, ctx).eq(f.amount)).toBe(true);
  });

  test('сверка сделок с проводками: расхождение обнаруживается', () => {
    expect(reconcile(bank).ok).toBe(true);
    d.principal = BN(99);
    const r = reconcile(bank);
    expect(r.ok).toBe(false);
    expect(r.diffs.map((x) => x.account)).toContain('DEPOSITS_CORP');
  });

  test('при возврате РЕПО залог освобождается', () => {
    const lot: Deal = {
      id: 'lot1', bankId: bank.id, kind: 'bond_holding', side: 'asset', counterpartyId: 'market', principal: BN(90), fxUsd: null,
      rate: D(0), startDay: 1, maturityDay: 90, interestMode: 'at_maturity', accrued: D(0), paid: D(0), accrualThrough: 0,
      status: 'active', carrying: BN(90), meta: { encumbered: BN(85) },
    };
    addDeal(bank, lot);
    const repo = openLiability(bank, ctx, { kind: 'repo', amount: BN(80), rate: D('0.15'), termDays: 6, meta: { collateral: [{ lotId: 'lot1', face: BN(85) }] } });
    for (let day = 1; day <= 6; day++) accrueDeal(bank, ctx, repo, day);
    const principal = flowsOf(repo).find((f) => f.kind === 'principal')!;
    settleFlow(bank, ctx, principal);
    expect((lot.meta.encumbered as { isZero(): boolean }).isZero()).toBe(true);
  });
});
