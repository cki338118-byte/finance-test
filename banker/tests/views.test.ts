import { beforeEach, describe, expect, test } from 'vitest';
import { BN, D } from '../src/engine/money';
import { defaultConfig } from '../src/engine/config';
import { maxBorrowerRate } from '../src/engine/assets';
import { applyEvent } from '../src/engine/events';
import { openInterbankLend } from '../src/engine/assets';
import { openLiability } from '../src/engine/deals';
import { applyOperation } from '../src/engine/operations';
import { capitalOf } from '../src/engine/norms';
import { fundingQuote } from '../src/engine/pricing';
import { createInitialBank, defaultBorrowers } from '../src/engine/seed';
import { buildFinance, buildInstruments, buildLoanOptions, buildMarket, buildOverview } from '../src/server/views';
import type { MarketOrder } from '../src/engine/market';
import type { BankState, GameContext } from '../src/engine/types';
import { makeBank, makeCtx, testConfig } from './helpers';

let ctx: GameContext;
let bank: BankState;
beforeEach(() => {
  ctx = makeCtx({ config: defaultConfig(), borrowers: defaultBorrowers() });
  bank = createInitialBank(ctx, { id: 'b1', name: 'Альфа', variant: 0 });
});

describe('главная: обзор банка', () => {
  test('девять показателей с подписью, справкой и состоянием; у здорового банка всё зелёное', () => {
    const o = buildOverview(bank, ctx);
    expect(o.kpis.map((k) => k.key)).toEqual(['total_cash', 'free_cash', 'equity', 'deposits', 'loans', 'month_profit', 'total_profit', 'upcoming', 'violations']);
    for (const k of o.kpis) {
      expect(k.label.length).toBeGreaterThan(3);
      expect(k.help).toBe(k.key);
      expect(['green', 'yellow', 'red']).toContain(k.status);
      expect(typeof k.value).toBe('string');
    }
    expect(o.kpis.find((k) => k.key === 'violations')!.unit).toBe('count');
    expect(o.kpis.find((k) => k.key === 'total_cash')!.unit).toBe('money');
    expect(o.kpis.every((k) => k.status === 'green')).toBe(true);
    expect(o.alerts).toEqual([]);
    expect(o.threeAnswers.problems).toContain('Всё хорошо');
    expect(o.gapAdvice).toEqual([]);
  });

  test('ближайшие платежи — не больше шести, с подписью дня и направлением', () => {
    const o = buildOverview(bank, ctx);
    expect(o.upcoming.length).toBeGreaterThan(0);
    expect(o.upcoming.length).toBeLessThanOrEqual(6);
    for (const u of o.upcoming) {
      expect(['in', 'out']).toContain(u.direction);
      expect(u.dayLabel).toMatch(/числа/);
      expect(u.memo.length).toBeGreaterThan(3);
    }
  });

  test('разрыв: красный показатель, предупреждение с датой и самый дешёвый способ решения', () => {
    const c = makeCtx({ config: testConfig({ norms: { reserve: { fine: { fixed: '0', pct: '0' } } } }), borrowers: defaultBorrowers() });
    const b = makeBank(c, { cash: BN(20), bondsFace: BN(90), bondsTermDays: 60 });
    applyOperation(b, c, { type: 'raise', instrument: 'deposit_corp', amount: BN(100), termDays: 21 });
    const br = c.borrowers.find((x) => x.id === 'b05')!;
    applyOperation(b, c, { type: 'loan', loanType: 'corporate', borrowerId: br.id, amount: BN(100), rate: maxBorrowerRate(br, c), termDays: 26, collateral: 'none', paymentMode: 'at_maturity' });
    const o = buildOverview(b, c);
    expect(o.alerts.some((a) => a.severity === 'danger' && a.message.includes('21-го числа'))).toBe(true);
    expect(o.kpis.find((k) => k.key === 'upcoming')!.status).not.toBe('green');
    expect(o.gapAdvice).toHaveLength(1);
    expect(o.gapAdvice[0].message).toContain('21-го числа');
    expect(o.gapAdvice[0].cheapest).not.toBeNull();
    expect(o.gapAdvice[0].cheapest!.title.length).toBeGreaterThan(5);
    expect(Number(o.gapAdvice[0].cheapest!.cost)).toBeGreaterThan(0);
  });

  test('предложение крупного вкладчика видно с понятным текстом', () => {
    applyEvent([bank], ctx, { type: 'big_depositor', bankId: 'b1', amount: BN(80), termDays: 15, rate: D('0.17'), expiresDay: 3 });
    const o = buildOverview(bank, ctx);
    expect(o.offers).toHaveLength(1);
    expect(o.offers[0]).toMatchObject({ amount: BN(80).toFixed(2), termDays: 15, expiresDay: 3 });
    expect(o.offers[0].text).toContain('80 млрд сумов');
  });
});

describe('привлечь деньги: инструменты', () => {
  test('все виды привлечения; лимит дня в первый день полный (регрессия ошибки первого дня)', () => {
    const r = buildInstruments(bank, ctx);
    expect(r.instruments.map((i) => i.key)).toEqual(['deposit_retail', 'deposit_corp', 'current_account', 'interbank', 'bond_issue', 'repo', 'capital']);
    for (const key of ['deposit_retail', 'deposit_corp', 'current_account', 'bond_issue'] as const) {
      const i = r.instruments.find((x) => x.key === key)!;
      expect(i.limitLeft, key).toBe(ctx.config.limits.dailyRaise[key].toFixed(2));
    }
  });

  test('ставки в ответе совпадают с ценой движка по сроку; срок-границы из настроек', () => {
    const r = buildInstruments(bank, ctx);
    const corp = r.instruments.find((i) => i.key === 'deposit_corp')!;
    expect(corp.termMin).toBe(7);
    expect(corp.termMax).toBe(60);
    const at21 = corp.rateByTerm!.find((x) => x.days === 21) ?? corp.rateByTerm![0];
    expect(D(at21.rate).eq(fundingQuote(bank, ctx, 'deposit_corp', at21.days, false).rate)).toBe(true);
    expect(corp.rateByTerm!.length).toBeGreaterThan(2);
    expect(corp.blurb.length).toBeGreaterThan(20);
  });

  test('РЕПО: без облигаций недоступно с причиной, с облигациями — сколько можно получить', () => {
    const poor = makeBank(makeCtx({ config: defaultConfig() }), { id: 'x', cash: BN(10) });
    const repoPoor = buildInstruments(poor, ctx).instruments.find((i) => i.key === 'repo')!;
    expect(repoPoor.available).toBe(false);
    expect(repoPoor.unavailableReason).toContain('облигац');
    const repo = buildInstruments(bank, ctx).instruments.find((i) => i.key === 'repo')!;
    expect(repo.available).toBe(true);
    expect(D(repo.maxAmount!).gt(0)).toBe(true);
  });

  test('капитал акционеров: остаток лимита 20% стартового капитала; межбанк ведёт на рынок', () => {
    const r = buildInstruments(bank, ctx);
    const cap = r.instruments.find((i) => i.key === 'capital')!;
    expect(D(cap.limitLeft!).toFixed(0)).toBe(BN(150).times('0.2').toFixed(0));
    expect(r.instruments.find((i) => i.key === 'interbank')!.link).toBe('/bank/market');
    expect(r.reserveRates).toEqual({ uzs: '0.04', fx: '0.07' });
    expect(r.fxRate).toBe('12000');
  });
});

describe('выдать кредит: данные для формы', () => {
  test('виды кредитов и все 20 заёмщиков с рейтингом словом, ставкой, остатком спроса', () => {
    const r = buildLoanOptions(bank, ctx);
    expect(r.loanTypes.map((t) => t.key).sort()).toEqual(['consumer', 'corporate', 'investment', 'mortgage', 'small_business']);
    expect(r.borrowers).toHaveLength(20);
    const d = r.borrowers.find((b) => b.rating === 'D')!;
    expect(d.ratingWord).toBe('очень рискованный');
    expect(r.borrowers.find((b) => b.rating === 'A')!.ratingWord).toBe('надёжный');
    for (const b of r.borrowers) {
      const src = ctx.borrowers.find((x) => x.id === b.id)!;
      expect(D(b.maxRate).eq(maxBorrowerRate(src, ctx))).toBe(true);
      expect(D(b.demandLeft).eq(src.demandLimit.minus(ctx.borrowerUsage[b.id] ?? 0))).toBe(true);
      expect(b.loanTypes.length).toBeGreaterThan(0);
    }
  });

  test('«сколько ещё можно до лимита» у каждого заёмщика: 25% капитала минус уже выданное, не меньше нуля', () => {
    const r = buildLoanOptions(bank, ctx);
    const capital = capitalOf(bank);
    const max = capital.times(ctx.config.norms.largeExposure.limit);
    for (const b of r.borrowers) {
      expect(D(b.limitRoom).eq(max.minus(D(b.exposure)).lt(0) ? 0 : max.minus(D(b.exposure))), b.id).toBe(true);
    }
    // у стартового банка у 18 заёмщиков уже по 30 млрд (около 80% лимита), у двух кредитов нет
    const withLoan = r.borrowers.filter((b) => D(b.exposure).gt(0));
    const without = r.borrowers.filter((b) => D(b.exposure).isZero());
    expect(withLoan).toHaveLength(18);
    for (const b of withLoan) expect(D(b.limitRoom).gt(0) && D(b.limitRoom).lt(BN(10))).toBe(true);
    for (const b of without) expect(D(b.limitRoom).eq(max)).toBe(true);
    // перебор: после крупного кредита места нет, число не уходит в минус
    const br = ctx.borrowers.find((x) => x.id === 'b01')!;
    applyOperation(bank, ctx, { type: 'raise', instrument: 'deposit_corp', amount: BN(150), termDays: 60 });
    const big = applyOperation(bank, ctx, { type: 'loan', loanType: br.loanTypes[0], borrowerId: br.id, amount: BN(60), rate: maxBorrowerRate(br, ctx).minus(D('0.02')), termDays: 30, collateral: br.collaterals[0], paymentMode: 'at_maturity' });
    expect(big.ok).toBe(true);
    expect(buildLoanOptions(bank, ctx).borrowers.find((b) => b.id === 'b01')!.limitRoom).toBe('0.00');
  });

  test('подписи обеспечения, средняя стоимость денег банка, облигации', () => {
    const r = buildLoanOptions(bank, ctx);
    expect(r.collaterals.find((c) => c.key === 'none')!.label).toBe('Без залога');
    expect(r.fundingRate).not.toBeNull();
    expect(D(r.fundingRate!).gt('0.05') && D(r.fundingRate!).lt('0.2')).toBe(true);
    expect(r.bonds.lots.length).toBeGreaterThan(0);
    expect(D(r.bonds.freeFace).gt(0)).toBe(true);
    expect(r.bonds.yieldByTerm.length).toBeGreaterThan(2);
    expect(r.bonds.buyTerms).toEqual({ min: 7, max: 90 });
    expect(D(r.cash).gt(0)).toBe(true);
  });

  test('банк без облигаций и кредитов: пустые списки без ошибок', () => {
    const r = buildLoanOptions(makeBank(ctx, { id: 'e', cash: BN(10) }), ctx);
    expect(r.bonds.lots).toEqual([]);
    expect(r.bonds.freeFace).toBe('0.00');
    expect(r.fundingRate).toBeNull();
  });
});

describe('финансы: дебиторы и кредиторы', () => {
  const sumBy = (rows: { amount: string }[]) => rows.reduce((t, r) => t.plus(D(r.amount)), D(0));

  test('стартовый банк: должники — 18 заёмщиков и государство (облигации), кредиторы — вкладчики и текущие счета; итоги равны суммам сделок', () => {
    const f = buildFinance(bank, ctx);
    const active = bank.deals.filter((d) => d.status === 'active');
    const principal = (pred: (d: (typeof active)[number]) => boolean) => active.filter(pred).reduce((t, d) => t.plus(d.principal), D(0));
    const { debtors, creditors } = f.parties;
    expect(debtors.filter((x) => x.role === 'borrower')).toHaveLength(18);
    expect(debtors.find((x) => x.role === 'bonds')).toBeDefined();
    expect(D(f.parties.totalDebtors).eq(principal((d) => d.side === 'asset' && d.kind !== 'interbank_lend' || d.kind === 'interbank_lend'))).toBe(true);
    expect(D(f.parties.totalCreditors).eq(principal((d) => d.side === 'liability'))).toBe(true);
    expect(sumBy(debtors).eq(D(f.parties.totalDebtors))).toBe(true);
    expect(sumBy(creditors).eq(D(f.parties.totalCreditors))).toBe(true);
    expect(creditors.map((x) => x.role).sort()).toEqual(expect.arrayContaining(['current_account', 'deposit_corp', 'deposit_retail']));
    // у заёмщика название из каталога, рейтинг и срок; строки по убыванию суммы
    const row = debtors.find((x) => x.role === 'borrower')!;
    expect(row.name).toMatch(/[А-Яа-я]/);
    expect(row.nextLabel).toMatch(/числа/);
    for (const list of [debtors, creditors]) for (let i = 1; i < list.length; i++) expect(D(list[i - 1].amount).gte(D(list[i].amount))).toBe(true);
  });

  test('межбанк: название банка берётся из списка названий, без списка — «Другой банк»; проценты к получению и к уплате', () => {
    const lender = createInitialBank(ctx, { id: 'b1', name: 'Альфа', variant: 0 });
    const op = applyOperation(lender, ctx, { type: 'raise', instrument: 'deposit_corp', amount: BN(10), termDays: 30 });
    expect(op.ok).toBe(true);
    openInterbankLend(lender, ctx, { counterpartyId: 'b2', amount: BN(5), rate: D('0.16'), termDays: 10 });
    openLiability(lender, ctx, { kind: 'interbank_borrow', amount: BN(3), rate: D('0.16'), termDays: 10, counterpartyId: 'b3' });
    const names = new Map([['b2', 'Бета'], ['b3', 'Гамма']]);
    const f = buildFinance(lender, ctx, names);
    expect(f.parties.debtors.find((x) => x.role === 'interbank')).toMatchObject({ name: 'Бета', amount: BN(5).toFixed(2), deals: 1 });
    expect(f.parties.creditors.find((x) => x.role === 'interbank')).toMatchObject({ name: 'Гамма', amount: BN(3).toFixed(2) });
    expect(buildFinance(lender, ctx).parties.debtors.find((x) => x.role === 'interbank')!.name).toBe('Другой банк');
  });

  test('несколько кредитов одному заёмщику складываются в одну строку; погашенные кредиты не показываются', () => {
    const br = ctx.borrowers.find((x) => x.id === 'b19')!; // у стартового банка кредита ему нет
    for (const amount of [2, 3]) {
      const r = applyOperation(bank, ctx, { type: 'loan', loanType: br.loanTypes[0], borrowerId: br.id, amount: BN(amount), rate: maxBorrowerRate(br, ctx).minus(D('0.02')), termDays: 30, collateral: br.collaterals[0], paymentMode: 'at_maturity' });
      expect(r.ok).toBe(true);
    }
    const rows = buildFinance(bank, ctx).parties.debtors.filter((x) => x.name === br.name);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: BN(5).toFixed(2), deals: 2 });
    bank.deals.filter((d) => d.counterpartyId === br.id).forEach((d) => { d.status = 'repaid'; });
    expect(buildFinance(bank, ctx).parties.debtors.some((x) => x.name === br.name)).toBe(false);
  });
});

describe('межбанковский рынок', () => {
  const order = (over: Partial<MarketOrder & { bankName: string; reliability: 'green' | 'yellow' | 'red' }> = {}) => ({
    id: 'o1', gameId: 'g1', bankId: 'b2', side: 'offer' as const, amount: BN(10), remaining: BN(10), rate: D('0.16'), termDays: 5,
    status: 'open' as const, createdDay: 1, bankName: 'Бета', reliability: 'green' as const, ...over,
  });

  test('чужие заявки с понятным пояснением; свои — отдельно', () => {
    const m = buildMarket([order(), order({ id: 'o2', bankId: 'b1', bankName: 'Альфа', side: 'request' })], bank, ctx);
    expect(m.orders).toHaveLength(1);
    expect(m.orders[0]).toMatchObject({ id: 'o1', bankName: 'Бета', reliability: 'green', sideText: 'Даёт в долг', mine: false });
    expect(m.orders[0].explain).toContain('Вы получите 10 млрд сумов');
    expect(m.orders[0].explain).toContain('5-го числа');
    expect(m.mine).toHaveLength(1);
    expect(m.mine[0].mine).toBe(true);
    expect(m.mine[0].explain).toContain('просите');
  });

  test('заявка «нужны деньги»: пояснение с точки зрения кредитора, проценты считает система', () => {
    const m = buildMarket([order({ side: 'request' })], bank, ctx);
    expect(m.orders[0].sideText).toBe('Просит в долг');
    expect(m.orders[0].explain).toContain('Вы дадите в долг 10 млрд сумов');
    expect(m.orders[0].interest).toBe('21917808.22'); // 10 млрд × 16% × 5 / 365
  });

  test('лучшие ставки по срокам и минимальный лот', () => {
    const m = buildMarket([order({ id: 'a', rate: D('0.17') }), order({ id: 'b', rate: D('0.155') }), order({ id: 'c', side: 'request', rate: D('0.2') })], bank, ctx);
    expect(m.best.find((x) => x.termDays === 5)).toEqual({ termDays: 5, bestOffer: '0.155', bestRequest: '0.2' });
    expect(m.minLot).toBe(BN(1).toFixed(2));
    expect(typeof m.cash).toBe('string');
  });

  test('чужие внутренности не раскрываются: только название, надёжность и условия заявки', () => {
    const m = buildMarket([order()], bank, ctx);
    expect(Object.keys(m.orders[0]).sort()).toEqual(['amount', 'bankName', 'explain', 'id', 'interest', 'maturityDay', 'mine', 'rate', 'reliability', 'remaining', 'side', 'sideText', 'termDays']);
  });
});
