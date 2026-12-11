import { beforeEach, describe, expect, test } from 'vitest';
import { BN, D, round2 } from '../src/engine/money';
import { interestForDays } from '../src/engine/interest';
import { accrueDeal, settleFlow } from '../src/engine/deals';
import { govYield, markBonds } from '../src/engine/assets';
import { addFlow, balanceSheet } from '../src/engine/ledger';
import { findGaps, forecastCash } from '../src/engine/calendar';
import { solveAllGaps, solveGap } from '../src/engine/options';
import { projectProfit } from '../src/engine/pnl';
import { applyOperation } from '../src/engine/operations';
import type { BankState, Borrower, GameContext } from '../src/engine/types';
import { makeBank, makeCtx, testConfig } from './helpers';

const borrower: Borrower = { id: 'br1', name: 'Агро-Юг', sector: 'сельское хозяйство', rating: 'B', demandLimit: BN(500), collaterals: ['none'], loanTypes: ['corporate'], maxRateBase: D('0.30') };

let ctx: GameContext;
let bank: BankState;

/** Сценарий ТЗ: деньги 20 млрд, облигации 90 млрд; день 1: депозит 100 млрд на 21 день + кредит 100 млрд на 26 дней. */
function scenario(withBonds = true) {
  ctx = makeCtx({
    borrowers: [borrower],
    config: testConfig({
      rates: {
        depositCorp: [{ upToDays: 9999, rate: '0.16' }], interbankRef: '0.16', interbankSpread: '0.01', repo: '0.15', repoHaircut: '0.05',
        extensionPremium: '0.015', bondSellSpread: '0.002',
      },
    }),
  });
  bank = withBonds ? makeBank(ctx, { cash: BN(20), bondsFace: BN(90), bondsTermDays: 60 }) : makeBank(ctx, { cash: BN(20) });
  expect(applyOperation(bank, ctx, { type: 'raise', instrument: 'deposit_corp', amount: BN(100), termDays: 21 }).ok).toBe(true);
  expect(applyOperation(bank, ctx, {
    type: 'loan', loanType: 'corporate', borrowerId: 'br1', amount: BN(100), rate: D('0.22'), termDays: 26, collateral: 'none', paymentMode: 'at_maturity',
  }).ok).toBe(true);
  return findGaps(forecastCash(bank, ctx, 1, 30));
}
const X = D('80920547945.21'); // 100 млрд − 20 млрд + проценты по депозиту 25-го

beforeEach(() => {
  scenario();
});

describe('варианты решения разрыва', () => {
  test('разрыв найден заранее: день 21, нехватка 80 920 547 945,21; закрывается 26-го на 6 дней', () => {
    const gaps = findGaps(forecastCash(bank, ctx, 1, 30));
    expect(gaps[0].startDay).toBe(21);
    const sol = solveGap(bank, ctx, gaps[0], { interbankBestRate: null });
    expect(sol.need.eq(X)).toBe(true);
    expect(sol.repayDay).toBe(26);
    expect(sol.borrowDays).toBe(6);
  });

  test('стоимость каждого варианта совпадает с независимым расчётом', () => {
    const gaps = findGaps(forecastCash(bank, ctx, 1, 30));
    const sol = solveGap(bank, ctx, gaps[0], { interbankBestRate: null });
    const by = (k: string) => sol.options.find((o) => o.kind === k)!;
    const cost = (rate: string, days: number) => round2(X.times(rate).times(days).div(365));

    expect(by('interbank').cost.eq(cost('0.17', 6))).toBe(true);       // ориентир 16% + спред 1 п.п.
    expect(by('interbank').approximate).toBe(true);
    expect(by('repo').cost.eq(cost('0.15', 6))).toBe(true);
    expect(by('extend_deposit').cost.eq(cost('0.175', 5))).toBe(true);  // 16% + 1,5 п.п.; продление оплачивает только 22–26-е
    const y = govYield(ctx, 60 - 21 + 1);                                // доходность облигаций на день разрыва
    expect(by('sell_bonds').cost.eq(round2(X.times('0.002')).plus(round2(X.times(y).times(6).div(365))))).toBe(true);
    expect(by('cut_lending').executable).toBe(false);
    expect(by('cut_lending').input).toBeNull();
    expect(by('cut_lending').cost.gt(0)).toBe(true);
  });

  test('самый дешёвый среди доступных и исполнимых подсвечен; ничего не проведено без подтверждения', () => {
    const gaps = findGaps(forecastCash(bank, ctx, 1, 30));
    const entries = bank.entries.length;
    const sol = solveGap(bank, ctx, gaps[0], { interbankBestRate: null });
    const cheapest = sol.options.filter((o) => o.cheapest);
    expect(cheapest).toHaveLength(1);
    const min = sol.options.filter((o) => o.available && o.executable).reduce((m, o) => (o.cost.lt(m.cost) ? o : m));
    expect(cheapest[0].kind).toBe(min.kind);
    expect(cheapest[0].kind).toBe('extend_deposit'); // 0,175 × 5 дней дешевле, чем 0,15 × 6 дней у РЕПО
    expect(bank.entries.length).toBe(entries);
    expect(bank.deals.filter((d) => d.kind === 'repo')).toHaveLength(0);
  });

  test('живая заявка на межбанке заменяет ориентир и снимает пометку «ориентировочно»', () => {
    const gaps = findGaps(forecastCash(bank, ctx, 1, 30));
    const sol = solveGap(bank, ctx, gaps[0], { interbankBestRate: D('0.155') });
    const ib = sol.options.find((o) => o.kind === 'interbank')!;
    expect(ib.approximate).toBe(false);
    expect(ib.rate!.eq('0.155')).toBe(true);
    expect(ib.cost.eq(round2(X.times('0.155').times(6).div(365)))).toBe(true);
  });

  test('готовые параметры операций: РЕПО и продление', () => {
    const gaps = findGaps(forecastCash(bank, ctx, 1, 30));
    const sol = solveGap(bank, ctx, gaps[0], { interbankBestRate: null });
    const repo = sol.options.find((o) => o.kind === 'repo')!;
    expect(repo.input).toMatchObject({ type: 'repo', termDays: 6 });
    expect((repo.input as { amount: { eq(x: unknown): boolean } }).amount.eq(X)).toBe(true);
    const ext = sol.options.find((o) => o.kind === 'extend_deposit')!;
    const dep = bank.deals.find((d) => d.kind === 'deposit_corp')!;
    expect(ext.input).toMatchObject({ type: 'extend_deposit', dealId: dep.id, extraDays: 5 });
    expect(ext.executeOnDay).toBe(21);
  });

  test('итоговая прибыль варианта = прогноз прибыли − стоимость', () => {
    const gaps = findGaps(forecastCash(bank, ctx, 1, 30));
    const sol = solveGap(bank, ctx, gaps[0], { interbankBestRate: null });
    const base = projectProfit(bank, ctx, 30);
    for (const o of sol.options) expect(o.profitAfter.eq(base.minus(o.cost))).toBe(true);
  });

  test('без облигаций РЕПО и продажа недоступны с понятной причиной', () => {
    const gaps = scenario(false);
    const sol = solveGap(bank, ctx, gaps[0], { interbankBestRate: null });
    const repo = sol.options.find((o) => o.kind === 'repo')!;
    const sell = sol.options.find((o) => o.kind === 'sell_bonds')!;
    expect(repo.available).toBe(false);
    expect(repo.unavailableReason).toContain('облигац');
    expect(sell.available).toBe(false);
    expect(sol.options.find((o) => o.cheapest)!.kind).toBe('extend_deposit');
  });

  test('продление недоступно, если разрыв вызван не возвратом депозита', () => {
    const b = makeBank(ctx, { id: 'b2', cash: BN(10) });
    addFlow(b, { id: 'o1', bankId: b.id, dealId: null, dueDay: 5, kind: 'principal', direction: 'out', amount: BN(30), status: 'scheduled', memo: 'тест', paidDay: null });
    const g = findGaps(forecastCash(b, ctx, 1, 30));
    const sol = solveGap(b, ctx, g[0], { interbankBestRate: null });
    const ext = sol.options.find((o) => o.kind === 'extend_deposit')!;
    expect(ext.available).toBe(false);
    expect(ext.unavailableReason).toContain('депозит');
  });

  test('если поступлений в календаре нет — источник возврата не найден, срок максимальный', () => {
    const b = makeBank(ctx, { id: 'b2', cash: BN(10) });
    addFlow(b, { id: 'o1', bankId: b.id, dealId: null, dueDay: 5, kind: 'principal', direction: 'out', amount: BN(30), status: 'scheduled', memo: 'тест', paidDay: null });
    const sol = solveGap(b, ctx, findGaps(forecastCash(b, ctx, 1, 30))[0], { interbankBestRate: null });
    expect(sol.repayDay).toBeNull();
    expect(sol.borrowDays).toBe(ctx.config.limits.terms.interbank.max);
    expect(sol.need.eq(BN(20))).toBe(true);
  });

  test('нет разрывов — нет вариантов', () => {
    const b = makeBank(ctx, { id: 'b2', cash: BN(10) });
    expect(solveAllGaps(b, ctx, { interbankBestRate: null })).toEqual([]);
  });
});

describe('прогноз прибыли', () => {
  test('совпадает с фактическим результатом, если ничего не менять (проценты, переоценка облигаций, возврат резерва)', () => {
    const projected = projectProfit(bank, ctx, 30);
    for (let day = 1; day <= 30; day++) {
      ctx.day = day;
      for (const d of bank.deals) accrueDeal(bank, ctx, d, day);
      markBonds(bank, ctx, day);
      for (const f of bank.flows.filter((x) => x.status === 'scheduled' && x.dueDay === day)) settleFlow(bank, ctx, f);
    }
    expect(balanceSheet(bank).profit.toFixed(2)).toBe(projected.toFixed(2));
  });

  test('на примере без облигаций: проценты по кредиту − проценты по депозиту (резерв возвращается при погашении)', () => {
    scenario(false);
    const loanInterest = interestForDays(BN(100), D('0.22'), 26);
    const depositInterest = interestForDays(BN(100), D('0.16'), 21);
    expect(projectProfit(bank, ctx, 30).toFixed(2)).toBe(loanInterest.minus(depositInterest).toFixed(2));
  });
});
