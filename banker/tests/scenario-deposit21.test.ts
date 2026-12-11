import { beforeEach, describe, expect, test } from 'vitest';
import { BN, D, round2 } from '../src/engine/money';
import { interestForDays } from '../src/engine/interest';
import { bondPrice, govYield } from '../src/engine/assets';
import { findGaps, forecastCash, gapMessage } from '../src/engine/calendar';
import { closeDayForGame } from '../src/engine/day';
import { balanceOf, balanceSheet, cloneBank } from '../src/engine/ledger';
import { applyOperation, previewOperation } from '../src/engine/operations';
import { solveGap, type GapOption } from '../src/engine/options';
import { projectProfit } from '../src/engine/pnl';
import type { BankState, Borrower, GameContext } from '../src/engine/types';
import { expectBalanced, makeBank, makeCtx, testConfig } from './helpers';

/**
 * Главный сценарий из ТЗ.
 * День 1: банк привлекает депозит 100 млрд на 21 день (основной долг — 21-го, проценты — 25-го) и выдаёт кредит 100 млрд,
 * который вернётся 26-го. Система обязана заранее найти кассовый разрыв 21-го, посчитать варианты (межбанк, РЕПО,
 * продажа облигаций, продление депозита), выбрать самый дешёвый, ничего не проводя без подтверждения,
 * и показать итоговую прибыль — которая должна совпасть с фактической после прохождения всех 30 дней.
 */
const borrower: Borrower = { id: 'br1', name: 'Агро-Юг', sector: 'сельское хозяйство', rating: 'B', demandLimit: BN(500), collaterals: ['none'], loanTypes: ['corporate'], maxRateBase: D('0.30') };
const zeroFine = { fine: { fixed: '0', pct: '0' } };
const noNormFines = { reserve: zeroFine, car: zeroFine, lcr: zeroFine, nsfr: zeroFine, hqla: zeroFine, largeExposure: zeroFine };

let ctx: GameContext;
let bank: BankState;

const loanInterest = interestForDays(BN(100), D('0.22'), 26);      // 1 567 123 287,67
const depositInterest = interestForDays(BN(100), D('0.16'), 21);   //   920 547 945,21
const X = D('80920547945.21'); // 100 − 20 + проценты по депозиту, выплачиваемые 25-го

function build() {
  ctx = makeCtx({
    borrowers: [borrower],
    config: testConfig({
      norms: noNormFines,
      rates: {
        depositCorp: [{ upToDays: 9999, rate: '0.16' }], interbankRef: '0.16', interbankSpread: '0.01', repo: '0.15', repoHaircut: '0.05',
        extensionPremium: '0.015', bondSellSpread: '0.002', govBase: '0.15', govSlope: '0.01',
      },
    }),
  });
  bank = makeBank(ctx, { cash: BN(20), bondsFace: BN(90), bondsTermDays: 60 });
  const raise = { type: 'raise' as const, instrument: 'deposit_corp' as const, amount: BN(100), termDays: 21 };
  const p = previewOperation(bank, ctx, raise);
  expect(p.ok).toBe(true);
  expect(applyOperation(bank, ctx, raise, { expectedHash: p.termsHash }).ok).toBe(true);
  expect(applyOperation(bank, ctx, {
    type: 'loan', loanType: 'corporate', borrowerId: 'br1', amount: BN(100), rate: D('0.22'), termDays: 26, collateral: 'none', paymentMode: 'at_maturity',
  }).ok).toBe(true);
}

/** Проходит 30 дней на копии банка; в день `onDay` проводит операцию варианта (если она есть). Возвращает фактическую прибыль. */
function playOut(option: GapOption | null, onDay = 21) {
  const b = cloneBank(bank);
  let emergency = D(0);
  for (let day = 1; day <= 30; day++) {
    ctx.day = day;
    if (option?.input && day === onDay) {
      const r = applyOperation(b, ctx, option.input);
      expect(r.ok, `${option.kind}: ${JSON.stringify((r as { blockers?: unknown }).blockers)}`).toBe(true);
    }
    const res = closeDayForGame([b], ctx);
    emergency = emergency.plus(res[b.id].emergencyDrawn);
    expectBalanced(b);
  }
  ctx.day = 1;
  return { profit: balanceSheet(b).profit, emergency, bank: b };
}

beforeEach(build);

describe('главный сценарий: депозит 100 млрд на 21 день', () => {
  test('кассовый разрыв найден заранее — в день 1 — с точной суммой и понятным сообщением', () => {
    expect(ctx.day).toBe(1);
    const gaps = findGaps(forecastCash(bank, ctx, 1, 30));
    expect(gaps).toHaveLength(1);
    expect(gaps[0].startDay).toBe(21);
    expect(gaps[0].shortfallByDay[0].shortfall.eq(BN(80))).toBe(true);          // 21-го: 20 − 100
    expect(gaps[0].maxShortfall.eq(X)).toBe(true);                               // 25-го добавляются проценты по депозиту
    expect(gapMessage(gaps[0], ctx)).toBe('ОПАСНОСТЬ! 21-го числа вашему банку не хватит 80 млрд сумов для возврата депозита.');
  });

  test('календарь: основной долг 21-го, проценты 25-го, возврат кредита 26-го', () => {
    const days = forecastCash(bank, ctx, 1, 30);
    const out21 = days.find((d) => d.day === 21)!.outflows;
    const out25 = days.find((d) => d.day === 25)!.outflows;
    const in26 = days.find((d) => d.day === 26)!.inflows;
    expect(out21.map((f) => f.amount.toFixed(2))).toEqual(['100000000000.00']);
    expect(out25.map((f) => f.amount.toFixed(2))).toEqual([depositInterest.toFixed(2)]);
    expect(in26.map((f) => f.amount.toFixed(2)).sort()).toEqual([BN(100).toFixed(2), loanInterest.toFixed(2)].sort());
  });

  test('варианты посчитаны и сравнены; самый дешёвый выбран; без подтверждения ничего не проведено', () => {
    const entries = bank.entries.length;
    const dealsBefore = bank.deals.length;
    const gap = findGaps(forecastCash(bank, ctx, 1, 30))[0];
    const sol = solveGap(bank, ctx, gap, { interbankBestRate: null });

    expect(sol.repayDay).toBe(26);
    expect(sol.borrowDays).toBe(6);
    const cost = (rate: string, days: number) => round2(sol.need.times(rate).times(days).div(365));
    const by = (k: string) => sol.options.find((o) => o.kind === k)!;
    expect(by('interbank').cost.eq(cost('0.17', 6))).toBe(true);
    expect(by('repo').cost.eq(cost('0.15', 6))).toBe(true);
    expect(by('extend_deposit').cost.eq(cost('0.175', 5))).toBe(true);
    const y = govYield(ctx, 60 - 21 + 1);
    expect(by('sell_bonds').cost.eq(round2(sol.need.times('0.002')).plus(round2(sol.need.times(y).times(6).div(365))))).toBe(true);

    const best = sol.options.filter((o) => o.cheapest);
    expect(best).toHaveLength(1);
    expect(best[0].kind).toBe('extend_deposit');
    // сравнение: продление < РЕПО < межбанк < продажа облигаций
    expect(by('extend_deposit').cost.lt(by('repo').cost)).toBe(true);
    expect(by('repo').cost.lt(by('interbank').cost)).toBe(true);
    expect(by('interbank').cost.lt(by('sell_bonds').cost)).toBe(true);

    expect(bank.entries.length).toBe(entries);
    expect(bank.deals.length).toBe(dealsBefore);
    expect(bank.deals.filter((d) => d.kind === 'repo' || d.kind === 'emergency')).toHaveLength(0);
  });

  test('прогноз прибыли = процентный доход по кредиту − проценты по депозиту + рост облигаций (независимый расчёт)', () => {
    const bonds = bank.deals.find((d) => d.kind === 'bond_holding')!;
    const gain = bondPrice(bonds.principal, govYield(ctx, 30), 30).minus(bonds.carrying); // на день 30 осталось 30 дней
    expect(projectProfit(bank, ctx, 30).toFixed(2)).toBe(loanInterest.minus(depositInterest).plus(gain).toFixed(2));
  });

  test('если ничего не делать, банк получает аварийный кредит и зарабатывает меньше любого из вариантов', () => {
    const doNothing = playOut(null);
    expect(doNothing.emergency.gt(0)).toBe(true);
    const sol = solveGap(bank, ctx, findGaps(forecastCash(bank, ctx, 1, 30))[0], { interbankBestRate: null });
    const base = projectProfit(bank, ctx, 30);
    expect(doNothing.profit.lt(base)).toBe(true);
    const cheapest = sol.options.find((o) => o.cheapest)!;
    expect(doNothing.profit.lt(base.minus(cheapest.cost))).toBe(true);
  });

  test.each(['repo', 'extend_deposit'] as const)('вариант «%s»: после подтверждения разрыва нет, итоговая прибыль = прогноз − стоимость', (kind) => {
    const sol = solveGap(bank, ctx, findGaps(forecastCash(bank, ctx, 1, 30))[0], { interbankBestRate: null });
    const option = sol.options.find((o) => o.kind === kind)!;
    const base = projectProfit(bank, ctx, 30);
    const run = playOut(option);
    expect(run.emergency.isZero()).toBe(true);
    expect(balanceOf(run.bank, 'EMERGENCY').isZero()).toBe(true);
    expect(run.profit.minus(option.profitAfter).abs().lte(D('0.05'))).toBe(true);
    expect(base.minus(run.profit).minus(option.cost).abs().lte(D('0.05'))).toBe(true);
  });

  test('вариант «sell_bonds»: аварийный кредит не нужен; потеря не меньше оценки и ненамного больше (проданные облигации не вернуть)', () => {
    const sol = solveGap(bank, ctx, findGaps(forecastCash(bank, ctx, 1, 30))[0], { interbankBestRate: null });
    const option = sol.options.find((o) => o.kind === 'sell_bonds')!;
    const base = projectProfit(bank, ctx, 30);
    const run = playOut(option);
    expect(run.emergency.lte(D('1'))).toBe(true);
    const lost = base.minus(run.profit);
    expect(lost.gte(option.cost.minus(D('0.05')))).toBe(true);
    // оценка стоимости считает потерю дохода за 6 дней разрыва; проданные облигации не вернуть до конца месяца,
    // поэтому реальная потеря больше не более чем на доход ещё за 5 дней
    expect(lost.lte(option.cost.plus(sol.need.times('0.16').times(5).div(365)))).toBe(true);
  });

  test('итоговая прибыль цепочки при самом дешёвом решении совпадает с независимым расчётом', () => {
    const sol = solveGap(bank, ctx, findGaps(forecastCash(bank, ctx, 1, 30))[0], { interbankBestRate: null });
    const cheapest = sol.options.find((o) => o.cheapest)!;
    const run = playOut(cheapest);
    const bonds = bank.deals.find((d) => d.kind === 'bond_holding')!;
    const bondGain = bondPrice(bonds.principal, govYield(ctx, 30), 30).minus(bonds.carrying);
    const extensionCost = interestForDays(sol.need, D('0.175'), 5);
    const expected = loanInterest.minus(depositInterest).plus(bondGain).minus(extensionCost);
    expect(run.profit.minus(expected).abs().lte(D('0.05'))).toBe(true);
    expect(balanceOf(run.bank, 'INC_LOAN_INTEREST').eq(loanInterest)).toBe(true);
    expect(balanceOf(run.bank, 'EXP_FINES').isZero()).toBe(true);
  });
});
