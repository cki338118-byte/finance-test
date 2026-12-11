import { beforeEach, describe, expect, test } from 'vitest';
import { BN, D } from '../src/engine/money';
import { accrueDeal, settleFlow } from '../src/engine/deals';
import { addDeal, balanceOf } from '../src/engine/ledger';
import {
  bondPrice, buyBond, defaultLoan, expectedLoss, freeBondFace, govYield, markBonds, maxBorrowerRate,
  openInterbankLend, openLoan, prepayLoan, sellBond,
} from '../src/engine/assets';
import { reconcile } from '../src/engine/reconcile';
import type { BankState, Borrower, CashFlow, Deal, GameContext } from '../src/engine/types';
import { expectBalanced, makeBank, makeCtx, testConfig } from './helpers';

let ctx: GameContext;
let bank: BankState;
beforeEach(() => {
  ctx = makeCtx({ config: testConfig({ loanTypes: { corporate: { fee: '0.005' } } }) });
  bank = makeBank(ctx, { cash: BN(200) });
});

const loanParams = (over: Record<string, unknown> = {}) => ({
  borrowerId: 'br1', loanType: 'corporate', amount: BN(100), rate: D('0.22'), termDays: 26,
  collateral: 'none', paymentMode: 'at_maturity' as const, rating: 'B' as const, ...over,
});
const flowsOf = (d: Deal): CashFlow[] =>
  bank.flows.filter((f) => f.dealId === d.id).sort((a, b) => a.dueDay - b.dueDay || a.kind.localeCompare(b.kind));

describe('ожидаемые потери', () => {
  test('100 млрд, рейтинг B, 30 дней, без залога = 0,6 млрд', () => {
    expect(expectedLoss(BN(100), 30, 'B', 'none', ctx.config).toFixed(2)).toBe('600000000.00');
  });
  test('линейно по сроку: 15 дней → 0,3 млрд', () => {
    expect(expectedLoss(BN(100), 15, 'B', 'none', ctx.config).toFixed(2)).toBe('300000000.00');
  });
  test('рейтинг D без залога — 4,8 млрд; залог деньгами снижает потери до 50 млн для B', () => {
    expect(expectedLoss(BN(100), 30, 'D', 'none', ctx.config).toFixed(2)).toBe('4800000000.00');
    expect(expectedLoss(BN(100), 30, 'B', 'cash', ctx.config).toFixed(2)).toBe('50000000.00');
  });
});

describe('кредиты', () => {
  test('выдача: деньги, комиссия, резерв и график', () => {
    const loan = openLoan(bank, ctx, loanParams());
    expect(loan.maturityDay).toBe(26);
    expect(balanceOf(bank, 'LOANS').eq(BN(100))).toBe(true);
    expect(balanceOf(bank, 'CASH').toFixed(2)).toBe('100500000000.00'); // 200 − 100 + комиссия 0,5%
    expect(balanceOf(bank, 'INC_FEES').toFixed(2)).toBe('500000000.00');
    // 100 млрд × 1% × 26/30 × 60% = 0,52 млрд
    expect(balanceOf(bank, 'LOAN_LOSS_RESERVE').toFixed(2)).toBe('-520000000.00');
    expect(balanceOf(bank, 'EXP_CREDIT_LOSS').toFixed(2)).toBe('520000000.00');
    expect(flowsOf(loan).map((f) => [f.kind, f.dueDay, f.direction, f.amount.toFixed(2)])).toEqual([
      ['interest', 26, 'in', '1567123287.67'],
      ['principal', 26, 'in', '100000000000.00'],
    ]);
    expectBalanced(bank);
  });

  test('режим «проценты в день процентов»: платёж процентов 25-го, основной долг 26-го', () => {
    const loan = openLoan(bank, ctx, loanParams({ paymentMode: 'interest_day' }));
    const interest = flowsOf(loan).filter((f) => f.kind === 'interest');
    expect(interest.map((f) => [f.dueDay, f.amount.toFixed(2)])).toEqual([[25, '1506849315.07'], [55, '60273972.60']]);
  });

  test('начисление, платёж и возврат резерва при погашении', () => {
    const loan = openLoan(bank, ctx, loanParams());
    ctx.borrowerUsage.br1 = BN(100);
    for (let d = 1; d <= 26; d++) accrueDeal(bank, ctx, loan, d);
    expect(balanceOf(bank, 'INC_LOAN_INTEREST').toFixed(2)).toBe('1567123287.67');
    expect(balanceOf(bank, 'ACCRUED_RECEIVABLE').toFixed(2)).toBe('1567123287.67');
    expectBalanced(bank);
    ctx.day = 26;
    for (const f of flowsOf(loan)) settleFlow(bank, ctx, f);
    expect(loan.status).toBe('repaid');
    expect(balanceOf(bank, 'LOANS').isZero()).toBe(true);
    expect(balanceOf(bank, 'ACCRUED_RECEIVABLE').isZero()).toBe(true);
    expect(balanceOf(bank, 'LOAN_LOSS_RESERVE').isZero()).toBe(true);
    expect(balanceOf(bank, 'EXP_CREDIT_LOSS').isZero()).toBe(true);
    expect(balanceOf(bank, 'CASH').toFixed(2)).toBe('202067123287.67'); // 200 − 100 + комиссия 0,5 + возврат 100 + проценты 1,567
    expect(ctx.borrowerUsage.br1.isZero()).toBe(true);
    expectBalanced(bank);
  });

  test('дефолт: потеря 60% = 60 млрд, возврат 40 млрд; резерв использован; начисленные проценты списаны', () => {
    const loan = openLoan(bank, ctx, loanParams());
    ctx.borrowerUsage.br1 = BN(100);
    for (let d = 1; d <= 5; d++) accrueDeal(bank, ctx, loan, d);
    const cashBefore = balanceOf(bank, 'CASH');
    const accrued = loan.accrued;
    const r = defaultLoan(bank, ctx, loan);
    expect(r.lost.toFixed(2)).toBe('60000000000.00');
    expect(r.recovered.toFixed(2)).toBe('40000000000.00');
    expect(balanceOf(bank, 'CASH').minus(cashBefore).toFixed(2)).toBe('40000000000.00');
    expect(balanceOf(bank, 'LOANS').isZero()).toBe(true);
    expect(balanceOf(bank, 'LOAN_LOSS_RESERVE').isZero()).toBe(true);
    expect(balanceOf(bank, 'ACCRUED_RECEIVABLE').isZero()).toBe(true);
    // расход по потерям: 60 млрд по телу + списанные проценты
    expect(balanceOf(bank, 'EXP_CREDIT_LOSS').toFixed(2)).toBe(D('60000000000').plus(accrued).toFixed(2));
    expect(loan.status).toBe('defaulted');
    expect(flowsOf(loan).every((f) => f.status === 'cancelled')).toBe(true);
    expect(ctx.borrowerUsage.br1.isZero()).toBe(true);
    expectBalanced(bank);
  });

  test('досрочное погашение: деньги получены с процентами, поток отменён, резерв возвращён', () => {
    const loan = openLoan(bank, ctx, loanParams());
    ctx.borrowerUsage.br1 = BN(100);
    for (let d = 1; d <= 10; d++) accrueDeal(bank, ctx, loan, d);
    const cash = balanceOf(bank, 'CASH');
    const accrued = loan.accrued;
    prepayLoan(bank, ctx, loan);
    expect(balanceOf(bank, 'CASH').minus(cash).toFixed(2)).toBe(BN(100).plus(accrued).toFixed(2));
    expect(loan.status).toBe('repaid');
    expect(balanceOf(bank, 'LOAN_LOSS_RESERVE').isZero()).toBe(true);
    expect(balanceOf(bank, 'ACCRUED_RECEIVABLE').isZero()).toBe(true);
    expect(flowsOf(loan).every((f) => f.status === 'cancelled')).toBe(true);
    expectBalanced(bank);
  });

  test('сверка: расхождение по кредитам обнаруживается', () => {
    const loan = openLoan(bank, ctx, loanParams());
    expect(reconcile(bank).ok).toBe(true);
    loan.principal = BN(99);
    expect(reconcile(bank).diffs.map((d) => d.account)).toContain('LOANS');
  });
});

describe('межбанковское размещение', () => {
  test('выдано другому банку: проценты и основной долг в день возврата', () => {
    const d = openInterbankLend(bank, ctx, { counterpartyId: 'b2', amount: BN(50), rate: D('0.16'), termDays: 5 });
    expect(balanceOf(bank, 'INTERBANK_ASSET').eq(BN(50))).toBe(true);
    expect(flowsOf(d).map((f) => [f.kind, f.dueDay, f.direction, f.amount.toFixed(2)])).toEqual([
      ['interest', 5, 'in', '109589041.10'],
      ['principal', 5, 'in', '50000000000.00'],
    ]);
    for (let day = 1; day <= 5; day++) accrueDeal(bank, ctx, d, day);
    expect(balanceOf(bank, 'INC_INTERBANK').toFixed(2)).toBe('109589041.10');
    ctx.day = 5;
    for (const f of flowsOf(d)) settleFlow(bank, ctx, f);
    expect(balanceOf(bank, 'INTERBANK_ASSET').isZero()).toBe(true);
    expect(balanceOf(bank, 'CASH').toFixed(2)).toBe('200109589041.10');
    expectBalanced(bank);
  });
});

describe('облигации', () => {
  test('цена = номинал / (1 + доходность × дни / 365); на погашении равна номиналу', () => {
    const face = BN(100);
    const expected = face.div(D(1).plus(D('0.15').times(60).div(365))).toDecimalPlaces(2, 4);
    expect(bondPrice(face, D('0.15'), 60).eq(expected)).toBe(true);
    expect(bondPrice(face, D('0.15'), 60).lt(face)).toBe(true);
    expect(bondPrice(face, D('0.15'), 0).eq(face)).toBe(true);
  });

  test('доходность растёт со сроком и сдвигается рынком', () => {
    expect(govYield(ctx, 60).gt(govYield(ctx, 10))).toBe(true);
    const base = govYield(ctx, 30);
    ctx.market.baseShift = D('0.02');
    expect(govYield(ctx, 30).minus(base).toFixed(4)).toBe('0.0200');
  });

  test('покупка: деньги списаны по цене, лот хранится по цене покупки и гасится по номиналу', () => {
    const lot = buyBond(bank, ctx, BN(100), 60);
    const price = bondPrice(BN(100), govYield(ctx, 60), 60);
    expect(lot.maturityDay).toBe(60);
    expect(lot.carrying.eq(price)).toBe(true);
    expect(balanceOf(bank, 'CASH').eq(BN(200).minus(price))).toBe(true);
    expect(balanceOf(bank, 'BONDS').eq(price)).toBe(true);
    const f = flowsOf(lot);
    expect(f.map((x) => [x.kind, x.dueDay, x.direction, x.amount.toFixed(2)])).toEqual([['principal', 60, 'in', '100000000000.00']]);
    expectBalanced(bank);
  });

  test('markBonds: за день стоимость растёт к номиналу; рост доходности на 2 п.п. её снижает', () => {
    const lot = buyBond(bank, ctx, BN(100), 60);
    const price0 = lot.carrying;
    const d1 = markBonds(bank, ctx, 1);
    const v1 = bondPrice(BN(100), govYield(ctx, 59), 59);
    expect(lot.carrying.eq(v1)).toBe(true);
    expect(d1.eq(v1.minus(price0))).toBe(true);
    expect(d1.gt(0)).toBe(true);
    expect(balanceOf(bank, 'INC_BOND').eq(d1)).toBe(true);
    ctx.market.baseShift = D('0.02');
    const d2 = markBonds(bank, ctx, 2);
    expect(d2.lt(0)).toBe(true);
    expect(lot.carrying.lt(v1)).toBe(true);
    expect(markBonds(bank, ctx, 2).isZero()).toBe(true); // повторная переоценка за тот же день ничего не меняет
    expectBalanced(bank);
  });

  test('погашение: переоценка в день срока даёт номинал, платёж закрывает лот', () => {
    const lot = buyBond(bank, ctx, BN(100), 10);
    const price = lot.carrying;
    markBonds(bank, ctx, 10);
    expect(lot.carrying.eq(BN(100))).toBe(true);
    ctx.day = 10;
    settleFlow(bank, ctx, flowsOf(lot)[0]);
    expect(lot.status).toBe('repaid');
    expect(balanceOf(bank, 'BONDS').isZero()).toBe(true);
    expect(balanceOf(bank, 'CASH').eq(BN(200).minus(price).plus(BN(100)))).toBe(true);
    expect(balanceOf(bank, 'INC_BOND').eq(BN(100).minus(price))).toBe(true);
    expectBalanced(bank);
  });

  test('продажа части лота: деньги = цена × (1 − спред), остаток номинала и поток обновлены', () => {
    const lot = buyBond(bank, ctx, BN(90), 60);
    const cash0 = balanceOf(bank, 'CASH');
    ctx.day = 5;
    const rem = 60 - 5 + 1;
    const market = bondPrice(BN(40), govYield(ctx, rem), rem);
    const proceeds = market.times(D(1).minus(ctx.config.rates.bondSellSpread)).toDecimalPlaces(2, 4);
    const r = sellBond(bank, ctx, lot, BN(40));
    expect(r.proceeds.eq(proceeds)).toBe(true);
    expect(balanceOf(bank, 'CASH').minus(cash0).eq(proceeds)).toBe(true);
    expect(lot.principal.eq(BN(50))).toBe(true);
    expect(flowsOf(lot)[0].amount.eq(BN(50))).toBe(true);
    expectBalanced(bank);
  });

  test('заложенные облигации продать нельзя; freeBondFace учитывает залог', () => {
    const lot = buyBond(bank, ctx, BN(90), 60);
    lot.meta.encumbered = BN(60);
    expect(freeBondFace(bank).eq(BN(30))).toBe(true);
    expect(() => sellBond(bank, ctx, lot, BN(40))).toThrow();
    expect(sellBond(bank, ctx, lot, BN(30)).proceeds.gt(0)).toBe(true);
  });

  test('freeBondFace игнорирует погашенные лоты', () => {
    const lot = buyBond(bank, ctx, BN(10), 5);
    lot.status = 'repaid';
    expect(freeBondFace(bank).isZero()).toBe(true);
  });

  test('сверка: переоценка и продажа не ломают подучёт облигаций', () => {
    const lot = buyBond(bank, ctx, BN(90), 60);
    markBonds(bank, ctx, 1);
    sellBond(bank, ctx, lot, BN(20));
    expect(reconcile(bank).ok).toBe(true);
  });
});

describe('максимальная ставка заёмщика', () => {
  test('база по рейтингу плюс сдвиг рынка', () => {
    const b: Borrower = { id: 'br1', name: 'X', sector: 'торговля', rating: 'B', demandLimit: BN(100), collaterals: ['none'], loanTypes: ['corporate'], maxRateBase: D('0.23') };
    expect(maxBorrowerRate(b, ctx).eq('0.23')).toBe(true);
    ctx.market.baseShift = D('0.02');
    expect(maxBorrowerRate(b, ctx).eq('0.25')).toBe(true);
  });
});
