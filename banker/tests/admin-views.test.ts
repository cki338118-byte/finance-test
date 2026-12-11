import { describe, expect, test } from 'vitest';
import { maxBorrowerRate } from '../src/engine/assets';
import { defaultConfig } from '../src/engine/config';
import { BN, D } from '../src/engine/money';
import { applyOperation } from '../src/engine/operations';
import { createInitialBank, defaultBorrowers } from '../src/engine/seed';
import { buildAdminBanks, trafficOf } from '../src/server/admin-views';
import { buildOverview } from '../src/server/views';
import type { BankState, GameContext } from '../src/engine/types';
import { makeBank, makeCtx, testConfig } from './helpers';

const zeroFine = { fine: { fixed: '0', pct: '0' } };
const noFines = { reserve: zeroFine, car: zeroFine, lcr: zeroFine, nsfr: zeroFine, hqla: zeroFine, largeExposure: zeroFine };

/** Сценарий из ТЗ: деньги 20 млрд, облигации 90 млрд; депозит 100 млрд на 21 день и кредит 100 млрд на 26 дней. */
function scenario(): { bank: BankState; ctx: GameContext } {
  const ctx = makeCtx({
    borrowers: defaultBorrowers(),
    config: testConfig({ norms: noFines, rates: { depositCorp: [{ upToDays: 9999, rate: '0.16' }], repo: '0.15', extensionPremium: '0.015', interbankRef: '0.16', interbankSpread: '0.01' } }),
  });
  const bank = makeBank(ctx, { id: 'b1', name: 'Альфа', cash: BN(20), bondsFace: BN(90), bondsTermDays: 60 });
  expect(applyOperation(bank, ctx, { type: 'raise', instrument: 'deposit_corp', amount: BN(100), termDays: 21 }).ok).toBe(true);
  const br = ctx.borrowers.find((b) => b.id === 'b05')!;
  expect(applyOperation(bank, ctx, { type: 'loan', loanType: 'corporate', borrowerId: br.id, amount: BN(100), rate: maxBorrowerRate(br, ctx), termDays: 26, collateral: 'none', paymentMode: 'at_maturity' }).ok).toBe(true);
  return { bank, ctx };
}

describe('светофор банка в таблице администратора', () => {
  test.each([
    ['лицензия отозвана', { revoked: true, gapDay: null, violations: 0 }, 'red'],
    ['разрыв в ближайшие 7 дней (сегодня — день 10, разрыв 16-го)', { revoked: false, gapDay: 16, violations: 0 }, 'red'],
    ['разрыв сегодня', { revoked: false, gapDay: 10, violations: 0 }, 'red'],
    ['два нарушения', { revoked: false, gapDay: null, violations: 2 }, 'red'],
    ['разрыв позже, чем через неделю (17-го)', { revoked: false, gapDay: 17, violations: 0 }, 'yellow'],
    ['одно нарушение', { revoked: false, gapDay: null, violations: 1 }, 'yellow'],
    ['всё в порядке', { revoked: false, gapDay: null, violations: 0 }, 'green'],
  ] as const)('%s → %s', (_n, input, expected) => {
    expect(trafficOf({ ...input, today: 10 })).toBe(expected);
  });
});

describe('таблица банков для администратора', () => {
  test('сценарий ТЗ: ближайший разрыв 21-го на 80 млрд; в день 1 это «жёлтый», за неделю до разрыва — «красный»', () => {
    const { bank, ctx } = scenario();
    const [row] = buildAdminBanks([bank], ctx);
    expect(row.nextGap).toEqual({ day: 21, dayLabel: '21-го числа', shortfall: '80000000000.00' });
    expect(row.traffic).toBe('yellow');
    ctx.day = 15;
    expect(buildAdminBanks([bank], ctx)[0].traffic).toBe('red');
  });

  test('здоровый стартовый банк: зелёный, разрыва нет, шесть нормативов с названиями, нарушений и штрафов нет', () => {
    const ctx = makeCtx({ config: defaultConfig(), borrowers: defaultBorrowers() });
    const bank = createInitialBank(ctx, { id: 'b1', name: 'Бета', variant: 0 });
    const [row] = buildAdminBanks([bank], ctx);
    expect(row).toMatchObject({ id: 'b1', name: 'Бета', status: 'active', traffic: 'green', nextGap: null, violations: 0, fines: '0.00' });
    expect(row.norms).toHaveLength(6);
    expect(row.norms.every((n) => n.ok && /[А-Яа-я]/.test(n.label))).toBe(true);
  });

  test('цифры таблицы совпадают с главной страницей игрока: капитал, прибыль, депозиты, кредиты, свободные деньги', () => {
    const ctx = makeCtx({ config: defaultConfig(), borrowers: defaultBorrowers() });
    const bank = createInitialBank(ctx, { id: 'b1', name: 'Бета', variant: 0 });
    const kpi = (key: string) => buildOverview(bank, ctx).kpis.find((k) => k.key === key)!.value;
    const [row] = buildAdminBanks([bank], ctx);
    expect(row.capital).toBe(kpi('equity'));
    expect(row.monthProfit).toBe(kpi('month_profit'));
    expect(row.totalProfit).toBe(kpi('total_profit'));
    expect(row.deposits).toBe(kpi('deposits'));
    expect(row.loans).toBe(kpi('loans'));
    expect(row.freeCash).toBe(kpi('free_cash'));
  });

  test('банк с отозванной лицензией: статус «revoked» и красный; банки идут в том порядке, в каком переданы', () => {
    const { bank, ctx } = scenario();
    const ok = makeBank(ctx, { id: 'b2', name: 'Бета', cash: BN(50) });
    bank.status = 'revoked';
    const rows = buildAdminBanks([ok, bank], ctx);
    expect(rows.map((r) => r.name)).toEqual(['Бета', 'Альфа']);
    expect(rows[1]).toMatchObject({ status: 'revoked', traffic: 'red' });
    expect(D(rows[0].capital).gt(0)).toBe(true);
  });
});
