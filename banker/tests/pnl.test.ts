import { beforeEach, describe, expect, test } from 'vitest';
import { BN, D } from '../src/engine/money';
import { interestForDays } from '../src/engine/interest';
import { accrueDeal, openLiability, settleFlow } from '../src/engine/deals';
import { openLoan } from '../src/engine/assets';
import { addFlow, postEntry, balanceSheet } from '../src/engine/ledger';
import { dashboard } from '../src/engine/dashboard';
import { earningsReport } from '../src/engine/pnl';
import { formatSum } from '../src/lib/format';
import type { BankState, Borrower, GameContext } from '../src/engine/types';
import { makeBank, makeCtx, testConfig } from './helpers';

const borrower: Borrower = { id: 'br1', name: 'Агро-Юг', sector: 'сельское хозяйство', rating: 'B', demandLimit: BN(1000), collaterals: ['none'], loanTypes: ['corporate'], maxRateBase: D('0.30') };
let ctx: GameContext;
let bank: BankState;
const line = (rows: { key: string }[], key: string) => rows.find((r) => r.key === key) as { key: string; received: ReturnType<typeof D>; accruedUnpaid: ReturnType<typeof D>; expected: ReturnType<typeof D> };

beforeEach(() => {
  ctx = makeCtx({ borrowers: [borrower], config: testConfig({ pdPerMonth: { B: '0', A: '0', C: '0', D: '0' } }) });
  bank = makeBank(ctx, { cash: BN(200) });
});

const lend = (amount: number, term: number, mode: 'at_maturity' | 'interest_day' = 'at_maturity') =>
  openLoan(bank, ctx, { borrowerId: 'br1', loanType: 'corporate', amount: BN(amount), rate: D('0.22'), termDays: term, collateral: 'none', paymentMode: mode, rating: 'B' });

describe('три колонки: получено, начислено, ожидается', () => {
  test('начисленный процент не считается полученными деньгами', () => {
    const loan = lend(100, 26);
    for (let day = 1; day <= 10; day++) accrueDeal(bank, ctx, loan, day);
    const r = earningsReport(bank, ctx);
    const l = line(r.income, 'loan_interest');
    expect(l.received.isZero()).toBe(true);
    expect(l.accruedUnpaid.eq(interestForDays(BN(100), D('0.22'), 10))).toBe(true);
  });

  test('сумма трёх колонок = полные проценты по сделке до срока', () => {
    const loan = lend(100, 26);
    for (let day = 1; day <= 10; day++) accrueDeal(bank, ctx, loan, day);
    const l = line(earningsReport(bank, ctx).income, 'loan_interest');
    expect(l.expected.eq(interestForDays(BN(100), D('0.22'), 26).minus(interestForDays(BN(100), D('0.22'), 10)))).toBe(true);
    expect(l.received.plus(l.accruedUnpaid).plus(l.expected).eq(interestForDays(BN(100), D('0.22'), 26))).toBe(true);
  });

  test('после платежа проценты становятся «полученными»', () => {
    const loan = lend(100, 26, 'interest_day');
    for (let day = 1; day <= 25; day++) accrueDeal(bank, ctx, loan, day);
    ctx.day = 25;
    settleFlow(bank, ctx, bank.flows.find((f) => f.dealId === loan.id && f.kind === 'interest' && f.dueDay === 25)!);
    const l = line(earningsReport(bank, ctx).income, 'loan_interest');
    expect(l.received.eq(interestForDays(BN(100), D('0.22'), 25))).toBe(true);
    expect(l.accruedUnpaid.isZero()).toBe(true);
    expect(l.expected.eq(interestForDays(BN(100), D('0.22'), 26).minus(interestForDays(BN(100), D('0.22'), 25)))).toBe(true);
  });

  test('расходы по депозитам считаются так же и отдельно от доходов', () => {
    const dep = openLiability(bank, ctx, { kind: 'deposit_corp', amount: BN(100), rate: D('0.16'), termDays: 21 });
    for (let day = 1; day <= 5; day++) accrueDeal(bank, ctx, dep, day);
    const e = line(earningsReport(bank, ctx).expenses, 'deposit_interest');
    expect(e.received.isZero()).toBe(true);
    expect(e.accruedUnpaid.eq(interestForDays(BN(100), D('0.16'), 5))).toBe(true);
    expect(e.expected.eq(interestForDays(BN(100), D('0.16'), 21).minus(interestForDays(BN(100), D('0.16'), 5)))).toBe(true);
  });
});

describe('итоги и показатели', () => {
  test('валовая, чистая процентная и чистая прибыль связаны через проводки', () => {
    const loan = lend(100, 26);
    const dep = openLiability(bank, ctx, { kind: 'deposit_corp', amount: BN(100), rate: D('0.16'), termDays: 21 });
    for (let day = 1; day <= 10; day++) { accrueDeal(bank, ctx, loan, day); accrueDeal(bank, ctx, dep, day); }
    const r = earningsReport(bank, ctx);
    const income = interestForDays(BN(100), D('0.22'), 10);
    const cost = interestForDays(BN(100), D('0.16'), 10);
    expect(r.grossInterestProfit.eq(income)).toBe(true);
    expect(r.netInterestProfit.eq(income.minus(cost))).toBe(true);
    expect(r.netProfit.eq(balanceSheet(bank).profit)).toBe(true);
    expect(r.netProfit.eq(income.minus(cost))).toBe(true);
  });

  test('ROA и ROE: прибыль 1 млрд за 10 дней при активах 1000 млрд → 3,65% годовых', () => {
    const b = makeBank(ctx, { id: 'b2', cash: BN(999) });
    postEntry(b, { day: 5, kind: 'fee', memo: 'комиссия', lines: [{ account: 'CASH', amount: BN(1) }, { account: 'INC_FEES', amount: BN(-1) }] }, ctx);
    b.lastClosedDay = 10;
    ctx.day = 11;
    const r = earningsReport(b, ctx);
    expect(r.roa!.toFixed(4)).toBe('0.0365');
    expect(r.roe!.toFixed(4)).toBe('0.0365');
    expect(r.nim).toBeNull(); // нет процентных активов
    expect(r.netProfit.eq(BN(1))).toBe(true);
  });

  test('пустой банк и первый день: показатели «нет данных», а не NaN', () => {
    const b = makeBank(ctx, { id: 'b3' });
    const r = earningsReport(b, ctx);
    expect(r.roa).toBeNull();
    expect(r.roe).toBeNull();
    expect(r.nim).toBeNull();
    expect(r.netProfit.isZero()).toBe(true);
  });

  test('прибыль за месяц и за сегодня', () => {
    postEntry(bank, { day: 1, kind: 'fee', memo: 'комиссия', lines: [{ account: 'CASH', amount: BN(3) }, { account: 'INC_FEES', amount: BN(-3) }] }, ctx);
    postEntry(bank, { day: 31, kind: 'fee', memo: 'комиссия', lines: [{ account: 'CASH', amount: BN(2) }, { account: 'INC_FEES', amount: BN(-2) }] }, ctx);
    ctx.day = 31;
    const r = earningsReport(bank, ctx);
    expect(r.monthProfit.eq(BN(2))).toBe(true);
    expect(r.todayProfit.eq(BN(2))).toBe(true);
    expect(r.netProfit.eq(BN(5))).toBe(true);
  });

  test('светофор прибыли: убыток — красный', () => {
    postEntry(bank, { day: 1, kind: 'loss', memo: 'штраф', lines: [{ account: 'EXP_FINES', amount: BN(1) }, { account: 'CASH', amount: BN(-1) }] }, ctx);
    expect(earningsReport(bank, ctx).traffic).toBe('red');
  });
});

describe('панель банка', () => {
  const kpi = (d: ReturnType<typeof dashboard>, key: string) => d.kpis.find((k) => k.key === key)!;

  test('девять крупных показателей', () => {
    const d = dashboard(bank, ctx);
    expect(d.kpis.map((k) => k.key)).toEqual([
      'total_cash', 'free_cash', 'equity', 'deposits', 'loans', 'month_profit', 'total_profit', 'upcoming', 'violations',
    ]);
    expect(kpi(d, 'total_cash').value.eq(BN(200))).toBe(true);
    expect(kpi(d, 'equity').value.eq(BN(200))).toBe(true);
    expect(d.kpis.every((k) => ['green', 'yellow', 'red'].includes(k.status) && k.help.length > 0)).toBe(true);
  });

  test('минимальный капитал: близко к минимуму — предупреждение, ниже — тревога с числом дней; показатель капитала меняет цвет', () => {
    const c = makeCtx({ borrowers: [borrower], config: testConfig({ license: { minCapital: String(BN(100)), minCapitalDays: 2 } }) });
    const rich = makeBank(c, { cash: BN(200) });
    expect(dashboard(rich, c).alerts.some((a) => a.code === 'min_capital')).toBe(false);
    const near = makeBank(c, { cash: BN(110) });
    const nearD = dashboard(near, c);
    expect(nearD.alerts.find((a) => a.code === 'min_capital')).toMatchObject({ severity: 'warn' });
    expect(kpi(nearD, 'equity').status).toBe('yellow');
    const low = makeBank(c, { cash: BN(80) });
    low.lowCapitalStreak = 1;
    const lowD = dashboard(low, c);
    const alert = lowD.alerts.find((a) => a.code === 'min_capital')!;
    expect(alert.severity).toBe('danger');
    expect(alert.message).toContain(formatSum(BN(100)));
    expect(alert.message).toMatch(/2 дн/);
    expect(alert.message).toMatch(/Уже 1 дн/);
    expect(kpi(lowD, 'equity').status).toBe('red');
    const off = makeCtx({ borrowers: [borrower], config: testConfig({ license: { minCapital: '0' } }) });
    expect(dashboard(makeBank(off, { cash: BN(1) }), off).alerts.some((a) => a.code === 'min_capital')).toBe(false);
  });

  test('здоровый банк: всё зелёное, проблем нет', () => {
    const d = dashboard(bank, ctx);
    expect(d.kpis.every((k) => k.status === 'green')).toBe(true);
    expect(d.alerts).toEqual([]);
    expect(d.threeAnswers.problems).toContain('Всё хорошо');
  });

  test('кассовый разрыв: красный показатель выплат и предупреждение с датой', () => {
    addFlow(bank, { id: 'o1', bankId: bank.id, dealId: null, dueDay: 5, kind: 'principal', direction: 'out', amount: BN(250), status: 'scheduled', memo: 'тест', paidDay: null });
    const d = dashboard(bank, ctx);
    expect(kpi(d, 'upcoming').status).toBe('red');
    expect(d.alerts.some((a) => a.code === 'gap' && a.message.includes('5-го числа'))).toBe(true);
    expect(d.upcoming).toHaveLength(1);
  });

  test('нарушенные нормативы считаются и подсвечиваются', () => {
    const b = makeBank(ctx, { id: 'b4', cash: BN(30) });
    openLiability(b, ctx, { kind: 'deposit_retail', amount: BN(1000), rate: D('0.16'), termDays: 60 });
    openLoan(b, ctx, { borrowerId: 'br1', loanType: 'corporate', amount: BN(1000), rate: D('0.22'), termDays: 60, collateral: 'none', paymentMode: 'at_maturity', rating: 'B' });
    const d = dashboard(b, ctx);
    expect(kpi(d, 'violations').value.gte(1)).toBe(true);
    expect(kpi(d, 'violations').status).not.toBe('green');
    expect(d.alerts.some((a) => a.code.startsWith('norm_'))).toBe(true);
  });

  test('три ответа главной страницы: деньги, заработок, проблемы', () => {
    const d = dashboard(bank, ctx);
    expect(d.threeAnswers.money).toContain(formatSum(BN(200)));
    expect(d.threeAnswers.earned).toContain('За месяц');
  });

  test('ближайшие выплаты — только следующие 7 дней', () => {
    addFlow(bank, { id: 'o1', bankId: bank.id, dealId: null, dueDay: 3, kind: 'principal', direction: 'out', amount: BN(5), status: 'scheduled', memo: 'скоро', paidDay: null });
    addFlow(bank, { id: 'o2', bankId: bank.id, dealId: null, dueDay: 20, kind: 'principal', direction: 'out', amount: BN(5), status: 'scheduled', memo: 'позже', paidDay: null });
    const d = dashboard(bank, ctx);
    expect(d.upcoming.map((f) => f.memo)).toEqual(['скоро']);
  });
});
