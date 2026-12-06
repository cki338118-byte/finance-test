import { defaultConfig, mergeConfig } from '../src/engine/config';
import { D } from '../src/engine/money';
import type { GameConfig, GameContext } from '../src/engine/types';

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? (T[K] extends { toFixed: unknown } ? unknown : DeepPartial<T[K]> | unknown) : unknown };

/** Конфиг для тестов: плоские ставки, без комиссий, опекса и надбавок — числа в тестах считаются руками. */
export function testConfig(over: DeepPartial<GameConfig> | Record<string, unknown> = {}): GameConfig {
  const base = mergeConfig(defaultConfig(), {
    opexAnnualRate: '0',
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
    borrowers: [],
    borrowerUsage: {},
    seed: 1,
    newId: () => `id-${++n}`,
    ...over,
  };
}
