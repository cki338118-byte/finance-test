import { beforeEach, describe, expect, test } from 'vitest';
import { defaultConfig } from '../src/engine/config';
import { BN, D } from '../src/engine/money';
import { accrueDeal, openLiability } from '../src/engine/deals';
import { openInterbankLend, openLoan } from '../src/engine/assets';
import { balanceOf, postEntry } from '../src/engine/ledger';
import { closeDayForBank, closeDayForGame } from '../src/engine/day';
import { checkLicense, revokeLicense } from '../src/engine/license';
import type { BankState, Borrower, GameContext } from '../src/engine/types';
import { expectBalanced, makeBank, makeCtx, testConfig } from './helpers';

const borrower: Borrower = { id: 'br1', name: 'Агро-Юг', sector: 'сельское хозяйство', rating: 'B', demandLimit: BN(1000), collaterals: ['none'], loanTypes: ['corporate'], maxRateBase: D('0.30') };
const zeroFine = { fine: { fixed: '0', pct: '0' } };
const noNormFines = { reserve: zeroFine, car: zeroFine, lcr: zeroFine, nsfr: zeroFine, hqla: zeroFine, largeExposure: zeroFine };

let ctx: GameContext;
beforeEach(() => {
  ctx = makeCtx({ borrowers: [borrower], config: testConfig({ norms: noNormFines }) });
});

const lend = (b: BankState, amount: number, term: number) =>
  openLoan(b, ctx, { borrowerId: 'br1', loanType: 'corporate', amount: BN(amount), rate: D('0.22'), termDays: term, collateral: 'none', paymentMode: 'at_maturity', rating: 'B' });

describe('условия отзыва лицензии', () => {
  test('здоровый банк лицензию сохраняет', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    expect(checkLicense(b, ctx)).toEqual({ revoke: false, reason: null });
  });

  test('капитал ≤ 0 → неплатёжеспособность', () => {
    const b = makeBank(ctx, { cash: BN(10) });
    postEntry(b, { day: 1, kind: 'loss', memo: 'убыток', lines: [{ account: 'EXP_FINES', amount: BN(20) }, { account: 'CASH', amount: BN(-20) }] }, ctx);
    const r = checkLicense(b, ctx);
    expect(r.revoke).toBe(true);
    expect(r.reason).toContain('капитал');
  });

  test('достаточность капитала ниже минимума два дня подряд', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    b.lowCarStreak = 1;
    expect(checkLicense(b, ctx).revoke).toBe(false);
    b.lowCarStreak = 2;
    const r = checkLicense(b, ctx);
    expect(r.revoke).toBe(true);
    expect(r.reason).toContain('4%');
  });

  test('капитал ниже минимального уставного капитала два дня подряд — лицензию отзывают; один день — ещё нет', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    expect(D(defaultConfig().license.minCapital).gt(0)).toBe(true); // по умолчанию минимум задан
    b.lowCapitalStreak = 1;
    expect(checkLicense(b, ctx).revoke).toBe(false);
    b.lowCapitalStreak = 2;
    const r = checkLicense(b, ctx);
    expect(r.revoke).toBe(true);
    expect(r.reason).toMatch(/минимальн/);
  });

  test('аварийный кредит не погашен 5 дней подряд', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    b.emergencyStreak = 4;
    expect(checkLicense(b, ctx).revoke).toBe(false);
    b.emergencyStreak = 5;
    const r = checkLicense(b, ctx);
    expect(r.revoke).toBe(true);
    expect(r.reason).toContain('аварийн');
  });
});

describe('отзыв лицензии и потери кредиторов', () => {
  test('кредитор межбанковского займа возвращает 50% основного долга, остальное и проценты списывает', () => {
    const a = makeBank(ctx, { id: 'b1', name: 'Альфа', cash: BN(100) });
    const b = makeBank(ctx, { id: 'b2', name: 'Бета', cash: BN(0) });
    const lent = openInterbankLend(a, ctx, { counterpartyId: 'b2', amount: BN(40), rate: D('0.16'), termDays: 10 });
    const borrowed = openLiability(b, ctx, { kind: 'interbank_borrow', amount: BN(40), rate: D('0.16'), termDays: 10, counterpartyId: 'b1' });
    lent.meta.pairId = borrowed.id;
    borrowed.meta.pairId = lent.id;
    for (let day = 1; day <= 3; day++) { accrueDeal(a, ctx, lent, day); accrueDeal(b, ctx, borrowed, day); }
    const accrued = lent.accrued;
    expect(accrued.gt(0)).toBe(true);
    ctx.day = 3;
    revokeLicense([a, b], b, ctx);

    expect(b.status).toBe('revoked');
    expect(b.revokedDay).toBe(3);
    expect(b.flows.every((f) => f.status !== 'scheduled')).toBe(true);
    expect(lent.status).toBe('defaulted');
    expect(a.flows.filter((f) => f.dealId === lent.id).every((f) => f.status === 'cancelled')).toBe(true);
    expect(balanceOf(a, 'CASH').eq(BN(60).plus(BN(20)))).toBe(true);      // 100 − 40 + 20 возмещено
    expect(balanceOf(a, 'INTERBANK_ASSET').isZero()).toBe(true);
    expect(balanceOf(a, 'ACCRUED_RECEIVABLE').isZero()).toBe(true);
    expect(balanceOf(a, 'EXP_CREDIT_LOSS').eq(BN(20).plus(accrued))).toBe(true);
    expect(a.pending.newsNew.some((n) => n.text.includes('Бета') && n.text.includes('лицензии'))).toBe(true);
    expectBalanced(a);
    expectBalanced(b);
  });

  test('возмещение берётся из настроек (recoveryRate)', () => {
    const c = makeCtx({ config: testConfig({ recoveryRate: '0.8', norms: noNormFines }) });
    const a = makeBank(c, { id: 'b1', name: 'Альфа', cash: BN(100) });
    const b = makeBank(c, { id: 'b2', name: 'Бета', cash: BN(0) });
    const lent = openInterbankLend(a, c, { counterpartyId: 'b2', amount: BN(40), rate: D('0.16'), termDays: 10 });
    const borrowed = openLiability(b, c, { kind: 'interbank_borrow', amount: BN(40), rate: D('0.16'), termDays: 10, counterpartyId: 'b1' });
    lent.meta.pairId = borrowed.id;
    borrowed.meta.pairId = lent.id;
    revokeLicense([a, b], b, c);
    expect(balanceOf(a, 'CASH').eq(BN(60).plus(BN(32)))).toBe(true);
  });
});

describe('закрытие дня для всей игры', () => {
  test('банк с аварийным кредитом 5 дней подряд теряет лицензию на пятый день, остальные работают', () => {
    const weak = makeBank(ctx, { id: 'b1', name: 'Слабый', cash: BN(10) });
    openLiability(weak, ctx, { kind: 'deposit_corp', amount: BN(30), rate: D('0.16'), termDays: 1 });
    lend(weak, 30, 60);
    const strong = makeBank(ctx, { id: 'b2', name: 'Сильный', cash: BN(100) });
    const revokedOn: number[] = [];
    for (let day = 1; day <= 6; day++) {
      ctx.day = day;
      const res = closeDayForGame([weak, strong], ctx);
      if (res.b1.revoked) revokedOn.push(day);
      expect(res.b2.revoked).toBe(false);
      expectBalanced(weak);
      expectBalanced(strong);
    }
    expect(revokedOn).toEqual([5]);
    expect(weak.status).toBe('revoked');
    expect(strong.status).toBe('active');
    expect(weak.pending.newsNew.some((n) => n.bankId === null && n.text.includes('Слабый'))).toBe(true);
  });

  test('капитал ≤ 0 → лицензия отзывается сразу при закрытии дня', () => {
    const b = makeBank(ctx, { id: 'b1', name: 'Банкрот', cash: BN(10) });
    postEntry(b, { day: 1, kind: 'loss', memo: 'убыток', lines: [{ account: 'EXP_FINES', amount: BN(20) }, { account: 'CASH', amount: BN(-20) }] }, ctx);
    const res = closeDayForGame([b], ctx);
    expect(res.b1.revoked).toBe(true);
    expect(b.status).toBe('revoked');
  });

  test('низкая достаточность капитала два дня подряд → отзыв на втором дне', () => {
    const b = makeBank(ctx, { id: 'b1', name: 'Рискованный', cash: BN(10) });
    openLiability(b, ctx, { kind: 'deposit_corp', amount: BN(320), rate: D('0.16'), termDays: 60 });
    lend(b, 330, 60);
    ctx.day = 1;
    expect(closeDayForGame([b], ctx).b1.revoked).toBe(false);
    ctx.day = 2;
    expect(closeDayForGame([b], ctx).b1.revoked).toBe(true);
  });

  test('уже отозванный банк пропускается и не ломает баланс', () => {
    const a = makeBank(ctx, { id: 'b1', cash: BN(10) });
    a.status = 'revoked';
    const res = closeDayForGame([a], ctx);
    expect(res.b1.revoked).toBe(false);
    expect(a.lastClosedDay).toBe(1);
    closeDayForBank(a, ctx);
  });
});

describe('минимальный капитал: счётчик дней при закрытии дня', () => {
  const closeWith = (capitalBn: number) => {
    const c = makeCtx({ borrowers: [borrower], config: testConfig({ norms: noNormFines, license: { minCapital: String(BN(50)) } }) });
    const b = makeBank(c, { cash: BN(capitalBn) });
    return { c, b };
  };
  test('ниже минимума счётчик растёт каждый день, выше — сбрасывается; на втором дне банк теряет лицензию', () => {
    const { c, b } = closeWith(40);
    closeDayForBank(b, c);
    expect(b.lowCapitalStreak).toBe(1);
    c.day = 2;
    closeDayForBank(b, c);
    expect(b.lowCapitalStreak).toBe(2);
    closeDayForGame([b], c);
    expect(b.status).toBe('revoked');
    expect(b.revokedDay).toBe(2);
    const ok = closeWith(80);
    ok.b.lowCapitalStreak = 1;
    closeDayForBank(ok.b, ok.c);
    expect(ok.b.lowCapitalStreak).toBe(0);
  });
});
