import { expect } from 'vitest';
import type Decimal from 'decimal.js';
import { defaultConfig, mergeConfig } from '../src/engine/config';
import { balanceSheet, createBank, drainPending, postEntry } from '../src/engine/ledger';
import { D, ZERO } from '../src/engine/money';
import { bondPrice, buyBond, govYield } from '../src/engine/assets';
import { defaultOptions } from '../src/engine/gameOptions';
import { reconcile } from '../src/engine/reconcile';
import type { BankState, GameConfig, GameContext } from '../src/engine/types';

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? (T[K] extends { toFixed: unknown } ? unknown : DeepPartial<T[K]> | unknown) : unknown };

/** Конфиг для тестов: плоские ставки, без комиссий, опекса и надбавок — числа в тестах считаются руками. */
export function testConfig(over: DeepPartial<GameConfig> | Record<string, unknown> = {}): GameConfig {
  const base = mergeConfig(defaultConfig(), {
    opexAnnualRate: '0',
    license: { minCapital: '0' }, // минимальный капитал в тестах выключен, пока тест сам его не задаст
    rates: {
      depositRetail: [{ upToDays: 9999, rate: '0.16' }],
      depositCorp: [{ upToDays: 9999, rate: '0.16' }],
      violationPremium: '0',
    },
    loanTypes: Object.fromEntries(
      Object.keys(defaultConfig().loanTypes).map((k) => [k, { fee: '0' }]),
    ),
  });
  return mergeConfig(base, over);
}

/** Контекст игры для тестов: день 1, игра идёт, id по порядку («id-1», «id-2», …). */
export function makeCtx(over: Partial<GameContext> = {}): GameContext {
  let n = 0;
  return {
    gameId: 'g1',
    day: 1,
    totalDays: 30,
    status: 'running',
    config: testConfig(),
    market: { baseShift: D(0), crisis: false, depositCapacityFactor: D(1) },
    fxRate: D(12000),
    options: defaultOptions(),
    borrowers: [],
    borrowerUsage: {},
    seed: 1,
    newId: () => `id-${++n}`,
    ...over,
  };
}

/**
 * Банк с ровно заданными деньгами; капитал = деньги + стоимость облигаций (если заданы bondsFace/bondsTermDays).
 */
export function makeBank(
  ctx: GameContext,
  opts: { id?: string; name?: string; cash?: Decimal; bondsFace?: Decimal; bondsTermDays?: number } = {},
): BankState {
  const bank = createBank(ctx, opts.id ?? 'b1', opts.name ?? 'Тест');
  const cash = opts.cash ?? ZERO;
  const term = opts.bondsTermDays ?? 60;
  const bondsCost = opts.bondsFace ? bondPrice(opts.bondsFace, govYield(ctx, term), term) : ZERO;
  const capital = cash.plus(bondsCost);
  if (capital.gt(0)) {
    postEntry(bank, { day: ctx.day, kind: 'setup', memo: 'стартовый капитал', lines: [{ account: 'CASH', amount: capital }, { account: 'CAPITAL_PAID', amount: capital.neg() }] }, ctx);
  }
  if (opts.bondsFace) buyBond(bank, ctx, opts.bondsFace, term);
  drainPending(bank);
  return bank;
}

/** Баланс сходится (Активы = Обязательства + Капитал + Прибыль) и остатки сделок совпадают с проводками. */
export function expectBalanced(bank: BankState): void {
  expect(balanceSheet(bank).diff.toFixed(2), 'баланс не сходится').toBe('0.00');
  const r = reconcile(bank);
  expect(r.ok, 'сделки не сходятся с проводками: ' + JSON.stringify(r.diffs.map((d) => [d.account, d.ledger.toFixed(2), d.deals.toFixed(2)]))).toBe(true);
}
