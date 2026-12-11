import { beforeEach, describe, expect, test } from 'vitest';
import { BN, D, round2 } from '../src/engine/money';
import { interestForDays } from '../src/engine/interest';
import { accrueDeal, openLiability, projectedInterestFlow } from '../src/engine/deals';
import { expectedLoss, openInterbankLend, openLoan } from '../src/engine/assets';
import { balanceOf } from '../src/engine/ledger';
import { applyEvent, autoInspection } from '../src/engine/events';
import { closeDayForGame } from '../src/engine/day';
import { applyOperation, validateOperation } from '../src/engine/operations';
import { fundingQuote } from '../src/engine/pricing';
import { reconcile } from '../src/engine/reconcile';
import type { BankState, Borrower, GameContext, Rating } from '../src/engine/types';
import { expectBalanced, makeBank, makeCtx, testConfig } from './helpers';

const mk = (id: string, rating: Rating = 'B'): Borrower =>
  ({ id, name: `Заёмщик ${id}`, sector: 'торговля', rating, demandLimit: BN(1000), collaterals: ['none'], loanTypes: ['corporate'], maxRateBase: D('0.30') });
const zeroFine = { fine: { fixed: '0', pct: '0' } };
const noNormFines = { reserve: zeroFine, car: zeroFine, lcr: zeroFine, nsfr: zeroFine, hqla: zeroFine, largeExposure: zeroFine };

let ctx: GameContext;
const lend = (b: BankState, borrowerId: string, amount: number, term = 30, rating: Rating = 'B') =>
  openLoan(b, ctx, { borrowerId, loanType: 'corporate', amount: BN(amount), rate: D('0.22'), termDays: term, collateral: 'none', paymentMode: 'at_maturity', rating });

beforeEach(() => {
  ctx = makeCtx({ borrowers: 'abcdefghijklmnop'.split('').map((i) => mk(i)), config: testConfig({ norms: noNormFines }) });
});

describe('массовое снятие депозитов', () => {
  test('10% депозита уходит сразу вместе с долей начисленных процентов; остаток пересчитан', () => {
    const b = makeBank(ctx, { cash: BN(200) });
    const dep = openLiability(b, ctx, { kind: 'deposit_corp', amount: BN(100), rate: D('0.16'), termDays: 21 });
    for (let day = 1; day <= 9; day++) accrueDeal(b, ctx, dep, day);
    ctx.day = 10;
    const accrued = dep.accrued;
    const cash0 = balanceOf(b, 'CASH');
    const { news } = applyEvent([b], ctx, { type: 'mass_withdrawal', share: D('0.1'), bankIds: [b.id] });
    const share = round2(accrued.times('0.1'));
    expect(balanceOf(b, 'CASH').eq(cash0.minus(BN(10)).minus(share))).toBe(true);
    expect(dep.principal.eq(BN(90))).toBe(true);
    expect(dep.accrued.eq(accrued.minus(share))).toBe(true);
    expect(balanceOf(b, 'DEPOSITS_CORP').eq(BN(90))).toBe(true);
    expect(projectedInterestFlow(dep, 25, ctx).toFixed(2)).toBe(interestForDays(BN(90), D('0.16'), 21).toFixed(2));
    const principalFlows = b.flows.filter((f) => f.dealId === dep.id && f.status === 'scheduled' && f.kind === 'principal');
    expect(principalFlows).toHaveLength(1);
    expect(principalFlows[0].amount.eq(BN(90))).toBe(true);
    expect(news.some((n) => n.bankId === b.id && n.text.includes('вклад'))).toBe(true);
    expect(reconcile(b).ok).toBe(true);
    expectBalanced(b);
  });

  test('если денег не хватает — сразу аварийный кредит регулятора', () => {
    const b = makeBank(ctx, { cash: BN(5) });
    openLiability(b, ctx, { kind: 'deposit_retail', amount: BN(100), rate: D('0.16'), termDays: 30 });
    lend(b, 'a', 100, 60);
    applyEvent([b], ctx, { type: 'mass_withdrawal', share: D('0.2'), bankIds: [b.id] });
    expect(balanceOf(b, 'CASH').gte(0)).toBe(true);
    expect(balanceOf(b, 'EMERGENCY').gt(0)).toBe(true);
    expectBalanced(b);
  });

  test('затрагивает только выбранные банки и текущие счета', () => {
    const a = makeBank(ctx, { id: 'b1', cash: BN(100) });
    const c = makeBank(ctx, { id: 'b2', cash: BN(100) });
    openLiability(a, ctx, { kind: 'current_account', amount: BN(50), rate: D('0.03'), termDays: null });
    openLiability(c, ctx, { kind: 'current_account', amount: BN(50), rate: D('0.03'), termDays: null });
    applyEvent([a, c], ctx, { type: 'mass_withdrawal', share: D('0.3'), bankIds: ['b1'] });
    expect(balanceOf(a, 'CURRENT_ACCOUNTS').eq(BN(35))).toBe(true);
    expect(balanceOf(c, 'CURRENT_ACCOUNTS').eq(BN(50))).toBe(true);
    expectBalanced(a);
  });
});

describe('дефолт заёмщика', () => {
  test('у всех банков: потеря 60%, возврат 40%, резерв использован, спрос заёмщика закрыт', () => {
    const a = makeBank(ctx, { id: 'b1', cash: BN(200) });
    const c = makeBank(ctx, { id: 'b2', cash: BN(200) });
    lend(a, 'a', 100);
    lend(c, 'a', 50);
    lend(c, 'b', 20);
    const cash = [balanceOf(a, 'CASH'), balanceOf(c, 'CASH')];
    const { news, ctx: next } = applyEvent([a, c], ctx, { type: 'borrower_default', borrowerId: 'a' });
    expect(balanceOf(a, 'CASH').minus(cash[0]).eq(BN(40))).toBe(true);
    expect(balanceOf(c, 'CASH').minus(cash[1]).eq(BN(20))).toBe(true);
    expect(balanceOf(a, 'LOANS').isZero()).toBe(true);
    expect(balanceOf(c, 'LOANS').eq(BN(20))).toBe(true); // заёмщик b не затронут
    expect(balanceOf(a, 'LOAN_LOSS_RESERVE').isZero()).toBe(true);
    expect(next.borrowers.find((x) => x.id === 'a')!.demandLimit.isZero()).toBe(true);
    expect(news.filter((n) => n.bankId === 'b1' || n.bankId === 'b2').length).toBeGreaterThanOrEqual(2);
    expect(news.every((n) => n.text.length > 10)).toBe(true);
    expectBalanced(a);
    expectBalanced(c);
  });
});

describe('рынок: повышение ставок и кризис', () => {
  test('повышение ставок: облигации дешевеют сразу, действующие сделки не меняются, новое фондирование дороже', () => {
    const b = makeBank(ctx, { cash: BN(100), bondsFace: BN(90), bondsTermDays: 60 });
    const dep = openLiability(b, ctx, { kind: 'deposit_corp', amount: BN(10), rate: D('0.16'), termDays: 30 });
    const quote0 = fundingQuote(b, ctx, 'deposit_corp', 30, false).rate;
    const bonds0 = balanceOf(b, 'BONDS');
    const { ctx: next } = applyEvent([b], ctx, { type: 'rate_hike', deltaRate: D('0.02') });
    expect(next.market.baseShift.eq('0.02')).toBe(true);
    expect(balanceOf(b, 'BONDS').lt(bonds0)).toBe(true);
    expect(balanceOf(b, 'INC_BOND').lt(0)).toBe(true);
    expect(dep.rate.eq('0.16')).toBe(true);
    expect(fundingQuote(b, next, 'deposit_corp', 30, false).rate.minus(quote0).toFixed(4)).toBe('0.0200');
    expectBalanced(b);
  });

  test('кризис: ставки растут, спрос на вклады падает, у части заёмщиков ухудшается рейтинг и растут резервы', () => {
    const b = makeBank(ctx, { cash: BN(1000) });
    for (const x of ctx.borrowers) lend(b, x.id, 10, 30);
    const provBefore = balanceOf(b, 'LOAN_LOSS_RESERVE');
    const { ctx: next, news } = applyEvent([b], ctx, { type: 'crisis', severity: 3 });
    expect(next.market.crisis).toBe(true);
    expect(next.market.baseShift.eq('0.03')).toBe(true);
    expect(next.market.depositCapacityFactor.eq('0.4')).toBe(true);
    const changed = next.borrowers.filter((x, i) => x.rating !== ctx.borrowers[i].rating);
    expect(changed.length).toBeGreaterThan(0);
    for (const x of changed) {
      expect(x.rating).toBe('C'); // B → C
      expect(x.maxRateBase.eq(ctx.config.maxRateByRating.C)).toBe(true);
      const loan = b.deals.find((d) => d.kind === 'loan' && d.counterpartyId === x.id)!;
      expect((loan.meta.provision as typeof loan.principal).eq(expectedLoss(BN(10), 30, 'C', 'none', ctx.config))).toBe(true);
      expect(loan.meta.rating).toBe('C');
    }
    expect(balanceOf(b, 'LOAN_LOSS_RESERVE').lt(provBefore)).toBe(true); // резерв (отрицательный счёт) вырос по модулю
    expect(news.some((n) => n.text.includes('кризис'))).toBe(true);
    expectBalanced(b);
  });

  test('кризис детерминирован: тот же вход — те же понижения рейтингов', () => {
    const b1 = makeBank(ctx, { cash: BN(10) });
    const r1 = applyEvent([b1], ctx, { type: 'crisis', severity: 2 }).ctx.borrowers.map((x) => x.rating).join('');
    const r2 = applyEvent([b1], ctx, { type: 'crisis', severity: 2 }).ctx.borrowers.map((x) => x.rating).join('');
    expect(r1).toBe(r2);
  });
});

describe('изменение курса доллара', () => {
  test('валютный депозит: обязательство 12 → 12,6 млрд, убыток 0,6 млрд, курс обновлён', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    const dep = openLiability(b, ctx, { kind: 'deposit_retail', amount: BN(12), rate: D('0.05'), termDays: 30, fxUsd: D('1000000') });
    const { ctx: next } = applyEvent([b], ctx, { type: 'fx_change', newRate: D('12600') });
    expect(next.fxRate.eq(12600)).toBe(true);
    expect(dep.principal.eq(BN(12.6))).toBe(true);
    expect(balanceOf(b, 'DEPOSITS_RETAIL').eq(BN(12.6))).toBe(true);
    expect(balanceOf(b, 'FX_RESULT').eq(BN(-0.6))).toBe(true);
    expect(reconcile(b).ok).toBe(true);
    expectBalanced(b);
  });

  test('валютные активы дорожают вместе с курсом: прибыль; начисленные проценты пересчитываются', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    const lent = openInterbankLend(b, ctx, { counterpartyId: 'x', amount: BN(12), rate: D('0.05'), termDays: 30 });
    lent.fxUsd = D('1000000');
    for (let day = 1; day <= 5; day++) accrueDeal(b, ctx, lent, day);
    const accrued = lent.accrued;
    applyEvent([b], ctx, { type: 'fx_change', newRate: D('12600') });
    expect(lent.principal.eq(BN(12.6))).toBe(true);
    expect(lent.accrued.eq(round2(accrued.times(12600).div(12000)))).toBe(true);
    expect(balanceOf(b, 'FX_RESULT').eq(BN(0.6).plus(lent.accrued.minus(accrued)))).toBe(true);
    expect(reconcile(b).ok).toBe(true);
    expectBalanced(b);
  });

  test('без валютных статей ничего не меняется, кроме курса', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    const entries = b.entries.length;
    const { ctx: next, news } = applyEvent([b], ctx, { type: 'fx_change', newRate: D('12600') });
    expect(next.fxRate.eq(12600)).toBe(true);
    expect(b.entries.length).toBe(entries);
    expect(news.some((n) => n.bankId === null)).toBe(true);
  });
});

describe('крупный вкладчик', () => {
  const offer = (bankId: string) => ({ type: 'big_depositor' as const, bankId, amount: BN(80), termDays: 20, rate: D('0.17'), expiresDay: 3 });

  test('предложение появляется у банка и принимается обычной операцией', () => {
    const b = makeBank(ctx, { cash: BN(10) });
    const { news } = applyEvent([b], ctx, offer(b.id));
    expect(b.offers).toHaveLength(1);
    expect(b.offers[0]).toMatchObject({ status: 'open', termDays: 20, expiresDay: 3 });
    expect(b.pending.offersTouched.size).toBe(1);
    expect(news.some((n) => n.bankId === b.id && n.text.includes('вкладчик'))).toBe(true);
    const r = applyOperation(b, ctx, { type: 'accept_offer', offerId: b.offers[0].id });
    expect(r.ok).toBe(true);
    const dep = b.deals.find((d) => d.kind === 'deposit_corp')!;
    expect(dep.principal.eq(BN(80))).toBe(true);
    expect(dep.rate.eq('0.17')).toBe(true);
    expect(dep.maturityDay).toBe(20);
    expect(b.offers[0].status).toBe('accepted');
    expect(balanceOf(b, 'CASH').eq(BN(90))).toBe(true);
    expectBalanced(b);
  });

  test('второй раз принять нельзя; чужого и просроченного предложения нет', () => {
    const b = makeBank(ctx, { cash: BN(10) });
    applyEvent([b], ctx, offer(b.id));
    const id = b.offers[0].id;
    expect(applyOperation(b, ctx, { type: 'accept_offer', offerId: id }).ok).toBe(true);
    expect(validateOperation(b, ctx, { type: 'accept_offer', offerId: id })[0].code).toBe('offer_not_open');
    expect(validateOperation(b, ctx, { type: 'accept_offer', offerId: 'нет' })[0].code).toBe('offer_not_found');
    const b2 = makeBank(ctx, { id: 'b2', cash: BN(10) });
    applyEvent([b2], ctx, offer(b2.id));
    ctx.day = 4;
    expect(validateOperation(b2, ctx, { type: 'accept_offer', offerId: b2.offers[0].id })[0].code).toBe('offer_expired');
  });

  test('предложение «просыхает» при закрытии дня после срока действия', () => {
    const b = makeBank(ctx, { cash: BN(10) });
    applyEvent([b], ctx, offer(b.id));
    ctx.day = 3;
    closeDayForGame([b], ctx);
    expect(b.offers[0].status).toBe('expired');
  });
});

describe('досрочное погашение кредита', () => {
  test('деньги получены с процентами, платежи отменены, резерв возвращён; только выбранные банки', () => {
    const a = makeBank(ctx, { id: 'b1', cash: BN(200) });
    const c = makeBank(ctx, { id: 'b2', cash: BN(200) });
    const la = lend(a, 'a', 100);
    const lc = lend(c, 'a', 50);
    for (let day = 1; day <= 10; day++) { accrueDeal(a, ctx, la, day); accrueDeal(c, ctx, lc, day); }
    const cash = balanceOf(a, 'CASH');
    const accrued = la.accrued;
    const { news } = applyEvent([a, c], ctx, { type: 'early_repayment', borrowerId: 'a', bankIds: ['b1'] });
    expect(balanceOf(a, 'CASH').minus(cash).eq(BN(100).plus(accrued))).toBe(true);
    expect(la.status).toBe('repaid');
    expect(a.flows.filter((f) => f.dealId === la.id).every((f) => f.status !== 'scheduled')).toBe(true);
    expect(balanceOf(a, 'LOAN_LOSS_RESERVE').isZero()).toBe(true);
    expect(lc.status).toBe('active');
    expect(news.some((n) => n.bankId === 'b1' && n.text.includes('досрочно'))).toBe(true);
    expectBalanced(a);
    expectBalanced(c);
  });
});

describe('проверка регулятора', () => {
  const violating = () => {
    const c = makeCtx({ borrowers: ctx.borrowers, config: testConfig() });
    const b = makeBank(c, { cash: BN(30) });
    openLiability(b, c, { kind: 'deposit_retail', amount: BN(1000), rate: D('0.16'), termDays: 60 });
    openLoan(b, c, { borrowerId: 'a', loanType: 'corporate', amount: BN(1000), rate: D('0.22'), termDays: 60, collateral: 'none', paymentMode: 'at_maturity', rating: 'B' });
    return { b, c };
  };

  test('штраф по каждому текущему нарушению ×2 и запись в историю', () => {
    const { b, c } = violating();
    const { news } = applyEvent([b], c, { type: 'inspection', bankIds: [b.id] });
    const reserve = b.violations.find((v) => v.norm === 'reserve')!;
    expect(reserve.fine.toFixed(2)).toBe('1400000000.00'); // (0,5 + 2% × 10 млрд) × 2
    expect(reserve.reason).toContain('Внеплановая проверка');
    expect(balanceOf(b, 'EXP_FINES').gte(reserve.fine)).toBe(true);
    expect(news.some((n) => n.bankId === b.id && n.text.includes('проверк'))).toBe(true);
    expectBalanced(b);
  });

  test('нарушений нет — «проверка прошла без нарушений», штрафов нет', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    const { news } = applyEvent([b], ctx, { type: 'inspection', bankIds: [b.id] });
    expect(b.violations).toHaveLength(0);
    expect(balanceOf(b, 'EXP_FINES').isZero()).toBe(true);
    expect(news.some((n) => n.text.includes('без нарушений'))).toBe(true);
  });

  test('автопроверка: нужна вероятность и минимум нарушений; результат воспроизводим', () => {
    const { b, c } = violating();
    c.config.inspection.autoProbability = D(1);
    expect(autoInspection(b, c)).toBe(true);
    c.config.inspection.autoProbability = D(0);
    expect(autoInspection(b, c)).toBe(false);
    c.config.inspection.autoProbability = D('0.5');
    expect(autoInspection(b, c)).toBe(autoInspection(b, c));
    const healthy = makeBank(c, { id: 'ok', cash: BN(100) });
    c.config.inspection.autoProbability = D(1);
    expect(autoInspection(healthy, c)).toBe(false);
  });

  test('параметр игры «автопроверки» выключен — внеплановой проверки при закрытии дня нет, остальное работает', () => {
    const { b, c } = violating();
    c.config.inspection.autoProbability = D(1);
    c.options = { ...c.options, autoInspection: false };
    closeDayForGame([b], c);
    expect(b.violations.some((v) => v.reason.includes('Внеплановая проверка'))).toBe(false);
    expect(b.violations.length).toBeGreaterThan(0); // обычные штрафы за нарушения идут как раньше
    expectBalanced(b);
  });

  test('при закрытии дня автопроверка добавляет внеплановые штрафы', () => {
    const { b, c } = violating();
    c.config.inspection.autoProbability = D(1);
    closeDayForGame([b], c);
    expect(b.violations.some((v) => v.reason.includes('Внеплановая проверка'))).toBe(true);
    expectBalanced(b);
  });
});

describe('страхование вкладов (параметр игры)', () => {
  const build = (insured: boolean) => {
    const c = makeCtx({ borrowers: ctx.borrowers, config: ctx.config, options: { ...ctx.options, depositInsurance: insured } });
    const b = makeBank(c, { cash: BN(500) });
    const retail = openLiability(b, c, { kind: 'deposit_retail', amount: BN(100), rate: D('0.16'), termDays: 30 });
    const corp = openLiability(b, c, { kind: 'deposit_corp', amount: BN(100), rate: D('0.16'), termDays: 30 });
    const current = openLiability(b, c, { kind: 'current_account', amount: BN(100), rate: D('0.03'), termDays: null });
    c.day = 5;
    return { c, b, retail, corp, current };
  };

  test('выключено (по умолчанию): массовое снятие забирает долю и у населения, и у предприятий, и с текущих счетов', () => {
    const { c, b, retail, corp, current } = build(false);
    applyEvent([b], c, { type: 'mass_withdrawal', share: D('0.2'), bankIds: [b.id] });
    expect(retail.principal.eq(BN(80))).toBe(true);
    expect(corp.principal.eq(BN(80))).toBe(true);
    expect(current.principal.eq(BN(80))).toBe(true);
    expectBalanced(b);
  });

  test('включено: вклады населения застрахованы и не трогаются, у предприятий и на текущих счетах снятие идёт как обычно', () => {
    const { c, b, retail, corp, current } = build(true);
    const cash0 = balanceOf(b, 'CASH');
    const { news } = applyEvent([b], c, { type: 'mass_withdrawal', share: D('0.2'), bankIds: [b.id] });
    expect(retail.principal.eq(BN(100))).toBe(true);
    expect(retail.status).toBe('active');
    expect(corp.principal.eq(BN(80))).toBe(true);
    expect(current.principal.eq(BN(80))).toBe(true);
    expect(balanceOf(b, 'CASH').lt(cash0.minus(BN(40)).plus(1))).toBe(true); // ушло 20 + 20 и проценты, а не 60
    expect(balanceOf(b, 'CASH').gt(cash0.minus(BN(45)))).toBe(true);
    expect(news.some((n) => n.text.includes('застрахованы'))).toBe(true);
    expectBalanced(b);
  });
});
