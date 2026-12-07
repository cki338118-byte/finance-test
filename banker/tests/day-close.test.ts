import { beforeEach, describe, expect, test } from 'vitest';
import { BN, D, round2 } from '../src/engine/money';
import { interestForDays } from '../src/engine/interest';
import { openLiability } from '../src/engine/deals';
import { openLoan } from '../src/engine/assets';
import { balanceOf, balanceSheet } from '../src/engine/ledger';
import { applyOperation } from '../src/engine/operations';
import { closeDayForBank } from '../src/engine/day';
import { rand01 } from '../src/engine/rng';
import type { BankState, Borrower, GameContext } from '../src/engine/types';
import { expectBalanced, makeBank, makeCtx, testConfig } from './helpers';

const borrower: Borrower = { id: 'br1', name: 'Агро-Юг', sector: 'сельское хозяйство', rating: 'B', demandLimit: BN(1000), collaterals: ['none'], loanTypes: ['corporate'], maxRateBase: D('0.30') };
const zeroFine = { fine: { fixed: '0', pct: '0' } };
const noNormFines = { reserve: zeroFine, car: zeroFine, lcr: zeroFine, nsfr: zeroFine, hqla: zeroFine, largeExposure: zeroFine };

let ctx: GameContext;
let bank: BankState;
const lend = (b: BankState, amount: number, termDays: number, rate = '0.22') =>
  openLoan(b, ctx, { borrowerId: 'br1', loanType: 'corporate', amount: BN(amount), rate: D(rate), termDays, collateral: 'none', paymentMode: 'at_maturity', rating: 'B' });
const closeDays = (b: BankState, from: number, to: number) => {
  for (let day = from; day <= to; day++) {
    ctx.day = day;
    closeDayForBank(b, ctx);
  }
};

beforeEach(() => {
  ctx = makeCtx({ borrowers: [borrower], config: testConfig({ norms: noNormFines }) });
  bank = makeBank(ctx, { cash: BN(10) });
});

describe('плановые платежи', () => {
  test('поступления и выплаты дня считаются нетто: аварийный кредит не нужен', () => {
    const b = makeBank(ctx, { id: 'b2', cash: BN(0) });
    openLiability(b, ctx, { kind: 'deposit_corp', amount: BN(40), rate: D('0.16'), termDays: 1 });
    lend(b, 40, 1);
    const r = closeDayForBank(b, ctx);
    expect(r.emergencyDrawn.isZero()).toBe(true);
    expect(r.paidOut.eq(BN(40))).toBe(true);
    expect(r.paidIn.eq(BN(40).plus(interestForDays(BN(40), D('0.22'), 1)))).toBe(true);
    expect(balanceOf(b, 'CASH').eq(interestForDays(BN(40), D('0.22'), 1))).toBe(true);
    expect(b.lastClosedDay).toBe(1);
    expectBalanced(b);
  });

  test('начисления дня попадают в результат и в проводки', () => {
    const b = makeBank(ctx, { id: 'b2', cash: BN(0) });
    openLiability(b, ctx, { kind: 'deposit_corp', amount: BN(100), rate: D('0.16'), termDays: 21 });
    const r = closeDayForBank(b, ctx);
    expect(r.accrued.eq(interestForDays(BN(100), D('0.16'), 1))).toBe(true);
    expect(balanceOf(b, 'EXP_DEPOSIT_INTEREST').eq(r.accrued)).toBe(true);
  });
});

describe('аварийный кредит регулятора', () => {
  const shortage = () => {
    openLiability(bank, ctx, { kind: 'deposit_corp', amount: BN(30), rate: D('0.16'), termDays: 1 });
    lend(bank, 30, 60); // деньги: 10 + 30 − 30 = 10 млрд, а завтра платить 30
  };

  test('нехватка 20 млрд: аварийный кредит 20 млрд + штраф 1% (0,2 млрд) занимается тем же кредитом, деньги = 0', () => {
    shortage();
    const r = closeDayForBank(bank, ctx);
    expect(balanceOf(bank, 'CASH').isZero()).toBe(true);
    expect(balanceOf(bank, 'EMERGENCY').toFixed(2)).toBe('20200000000.00');
    expect(balanceOf(bank, 'EXP_FINES').toFixed(2)).toBe('200000000.00');
    expect(r.emergencyDrawn.toFixed(2)).toBe('20200000000.00');
    expect(r.fines.toFixed(2)).toBe('200000000.00');
    const e = bank.deals.find((d) => d.kind === 'emergency')!;
    expect(e.rate.eq('0.30')).toBe(true);
    expect(e.startDay).toBe(2);
    expect(e.maturityDay).toBe(2);
    expect(e.counterpartyId).toBe('regulator');
    expect(bank.emergencyStreak).toBe(1);
    expectBalanced(bank);
  });

  test('на следующий день долг переоформляется: штраф только на новые проценты, серия растёт', () => {
    shortage();
    closeDayForBank(bank, ctx);
    ctx.day = 2;
    const r2 = closeDayForBank(bank, ctx);
    const interest = interestForDays(D('20200000000'), D('0.30'), 1);
    const shortfall = D('20200000000').plus(interest);
    const fine = round2(interest.times('0.01'));
    expect(r2.emergencyDrawn.eq(shortfall.plus(fine))).toBe(true);
    expect(r2.fines.eq(fine)).toBe(true);
    expect(balanceOf(bank, 'EMERGENCY').eq(shortfall.plus(fine))).toBe(true);
    expect(bank.emergencyStreak).toBe(2);
    expect(balanceOf(bank, 'CASH').isZero()).toBe(true);
    expectBalanced(bank);
  });
});

describe('защита от повтора и замороженный банк', () => {
  test('Review 5: повторное закрытие того же дня ничего не меняет', () => {
    openLiability(bank, ctx, { kind: 'deposit_corp', amount: BN(30), rate: D('0.16'), termDays: 1 });
    lend(bank, 30, 60);
    closeDayForBank(bank, ctx);
    const snap = JSON.stringify(balanceSheet(bank));
    const entries = bank.entries.length;
    const r = closeDayForBank(bank, ctx);
    expect(JSON.stringify(balanceSheet(bank))).toBe(snap);
    expect(bank.entries.length).toBe(entries);
    expect(r.accrued.isZero() && r.paidOut.isZero() && r.emergencyDrawn.isZero()).toBe(true);
  });

  test('банк с отозванной лицензией не обрабатывается', () => {
    openLiability(bank, ctx, { kind: 'deposit_corp', amount: BN(30), rate: D('0.16'), termDays: 1 });
    bank.status = 'revoked';
    const entries = bank.entries.length;
    closeDayForBank(bank, ctx);
    expect(bank.entries.length).toBe(entries);
  });
});

describe('расходы на содержание', () => {
  test('опекс начисляется ежедневно и выплачивается в последний день месяца', () => {
    const c = makeCtx({ borrowers: [borrower], config: testConfig({ opexAnnualRate: '0.025', norms: noNormFines }) });
    const b = makeBank(c, { cash: BN(365) });
    for (let day = 1; day <= 30; day++) { c.day = day; closeDayForBank(b, c); }
    expect(balanceOf(b, 'EXP_OPEX').toFixed(2)).toBe('750000000.00');
    expect(balanceOf(b, 'OPEX_PAYABLE').isZero()).toBe(true);
    expect(balanceOf(b, 'CASH').toFixed(2)).toBe('364250000000.00');
    expectBalanced(b);
  });
});

describe('нормативы при закрытии дня', () => {
  test('нарушение резерва: запись в историю, штраф в расходах, новость', () => {
    const c = makeCtx({ borrowers: [borrower], config: testConfig() });
    const b = makeBank(c, { cash: BN(30) });
    openLiability(b, c, { kind: 'deposit_retail', amount: BN(1000), rate: D('0.16'), termDays: 60 });
    openLoan(b, c, { borrowerId: 'br1', loanType: 'corporate', amount: BN(1000), rate: D('0.22'), termDays: 60, collateral: 'none', paymentMode: 'at_maturity', rating: 'B' });
    const r = closeDayForBank(b, c);
    const reserve = r.violations.find((v) => v.norm === 'reserve')!;
    expect(reserve.shortfall.eq(BN(10))).toBe(true);
    expect(reserve.fine.toFixed(2)).toBe('700000000.00'); // 0,5 млрд + 2% × 10 млрд
    expect(reserve.reason).toContain('резерв');
    expect(b.violations).toHaveLength(r.violations.length);
    expect(b.pending.violationsNew).toHaveLength(r.violations.length);
    expect(r.fines.eq(r.violations.reduce((s, v) => s.plus(v.fine), D(0)))).toBe(true);
    expect(balanceOf(b, 'EXP_FINES').eq(r.fines)).toBe(true);
    expect(b.pending.newsNew.length).toBeGreaterThan(0);
    expect(b.pending.newsNew[0].text).toContain('Штраф');
    expectBalanced(b);
  });

  test('если администратор обнулил штрафы, новость не говорит «Штраф 0 сумов», а объясняет нарушение', () => {
    const zero = { fine: { fixed: '0', pct: '0' } };
    const c = makeCtx({ borrowers: [borrower], config: testConfig({ norms: { reserve: zero, car: zero, lcr: zero, nsfr: zero, hqla: zero, largeExposure: zero } }) });
    const b = makeBank(c, { cash: BN(30) });
    openLiability(b, c, { kind: 'deposit_retail', amount: BN(1000), rate: D('0.16'), termDays: 60 });
    openLoan(b, c, { borrowerId: 'br1', loanType: 'corporate', amount: BN(1000), rate: D('0.22'), termDays: 60, collateral: 'none', paymentMode: 'at_maturity', rating: 'B' });
    const r = closeDayForBank(b, c);
    expect(r.violations.length).toBeGreaterThan(0);
    expect(r.fines.isZero()).toBe(true);
    const texts = b.pending.newsNew.map((n) => n.text);
    expect(texts.length).toBeGreaterThan(0);
    for (const t of texts) {
      expect(t).not.toMatch(/Штраф 0 сумов/);
      expect(t).toContain('Штраф не назначен');
    }
  });

  test('если нарушений нет — ни штрафов, ни записей', () => {
    const c = makeCtx({ borrowers: [borrower], config: testConfig() });
    const b = makeBank(c, { cash: BN(100) });
    const r = closeDayForBank(b, c);
    expect(r.violations).toEqual([]);
    expect(r.fines.isZero()).toBe(true);
    expect(b.violations).toHaveLength(0);
  });

  test('низкая достаточность капитала (CAR < 4%) считает дни подряд', () => {
    const b = makeBank(ctx, { cash: BN(10) });
    openLiability(b, ctx, { kind: 'deposit_corp', amount: BN(320), rate: D('0.16'), termDays: 60 });
    lend(b, 330, 60);
    closeDays(b, 1, 1);
    expect(b.lowCarStreak).toBe(1);
    closeDays(b, 2, 2);
    expect(b.lowCarStreak).toBe(2);
  });
});

describe('30 дней подряд', () => {
  test('сценарий с разрывом: баланс сходится после каждого дня, аварийный кредит погашается после возврата кредита', () => {
    const c = makeCtx({ borrowers: [borrower], config: testConfig({ rates: { depositCorp: [{ upToDays: 9999, rate: '0.16' }] }, norms: noNormFines }) });
    ctx = c;
    const b = makeBank(c, { cash: BN(20) });
    expect(applyOperation(b, c, { type: 'raise', instrument: 'deposit_corp', amount: BN(100), termDays: 21 }).ok).toBe(true);
    expect(applyOperation(b, c, { type: 'loan', loanType: 'corporate', borrowerId: 'br1', amount: BN(100), rate: D('0.22'), termDays: 26, collateral: 'none', paymentMode: 'at_maturity' }).ok).toBe(true);
    let emergencyDays = 0;
    for (let day = 1; day <= 30; day++) {
      c.day = day;
      closeDayForBank(b, c);
      expectBalanced(b);
      expect(balanceOf(b, 'CASH').gte(0)).toBe(true);
      if (balanceOf(b, 'EMERGENCY').gt(0)) emergencyDays++;
    }
    expect(emergencyDays).toBe(5); // дни 21–25 вечером долг есть; 26-го поступления его гасят
    expect(balanceOf(b, 'EMERGENCY').isZero()).toBe(true);
    expect(b.emergencyStreak).toBe(0);
  });
});

describe('детерминированный ГСЧ', () => {
  test('rand01: одинаковый вход — одинаковый результат, диапазон [0, 1), разные ключи различаются', () => {
    expect(rand01(1, 5, 'b1')).toBe(rand01(1, 5, 'b1'));
    expect(rand01(1, 5, 'b1')).not.toBe(rand01(1, 5, 'b2'));
    expect(rand01(1, 5, 'b1')).not.toBe(rand01(2, 5, 'b1'));
    for (let i = 0; i < 200; i++) {
      const v = rand01(7, i, 'k');
      expect(v >= 0 && v < 1).toBe(true);
    }
  });
});
