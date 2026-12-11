import Decimal from 'decimal.js';
import { BN, D } from './money';
import type { GameConfig, NormConfig } from './types';

const norm = (limit: string, mode: 'allow' | 'forbid' = 'allow'): NormConfig => ({
  limit: D(limit),
  mode,
  fine: { fixed: BN('0.5'), pct: D('0.02') },
});

/** Стартовые настройки игры (дизайн §8, §10, §18). Каждый вызов возвращает независимую копию. */
export function defaultConfig(): GameConfig {
  return {
    daysInMonth: 30,
    interestDay: 25,
    rates: {
      currentAccount: D('0.03'),
      depositRetail: [{ upToDays: 30, rate: D('0.14') }, { upToDays: 9999, rate: D('0.16') }],
      depositCorp: [{ upToDays: 30, rate: D('0.13') }, { upToDays: 9999, rate: D('0.15') }],
      fxDeposit: D('0.05'),
      bondIssue: D('0.18'),
      interbankRef: D('0.16'), interbankSpread: D('0.01'),
      repo: D('0.15'), repoHaircut: D('0.05'),
      govBase: D('0.15'), govSlope: D('0.01'),
      bondSellSpread: D('0.002'),
      emergencyRate: D('0.30'), emergencyFine: D('0.01'),
      extensionPremium: D('0.015'),
      violationPremium: D('0.005'),
    },
    limits: {
      dailyRaise: {
        deposit_retail: BN(200), deposit_corp: BN(300), current_account: BN(150), bond_issue: BN(300),
      },
      capitalInjectionShare: D('0.20'),
      minLot: BN(1),
      terms: {
        deposit_retail: { min: 7, max: 60 }, deposit_corp: { min: 7, max: 60 },
        bond_issue: { min: 14, max: 60 }, repo: { min: 1, max: 30 }, interbank: { min: 1, max: 30 },
        bond_buy: { min: 7, max: 90 },
      },
    },
    norms: {
      reserve: norm('1'), car: norm('0.12'), lcr: norm('1'), nsfr: norm('1'), hqla: norm('0.10'),
      largeExposure: norm('0.25'),
    },
    reserveRates: { uzs: D('0.04'), fx: D('0.07') },
    lcr: { horizonDays: 30, runoffCurrent: D('0.10'), inflowFactor: D('0.5'), inflowCap: D('0.75') },
    nsfr: {
      longDays: 30,
      asf: {
        capital: { short: D('1'), long: D('1') },
        current_account: { short: D('0.5'), long: D('0.5') },
        deposit_retail: { short: D('0.6'), long: D('0.9') },
        deposit_corp: { short: D('0.3'), long: D('0.6') },
        bond_issue: { short: D('0.3'), long: D('0.8') },
        interbank_borrow: { short: D('0'), long: D('0.3') },
        repo: { short: D('0'), long: D('0.2') },
        emergency: { short: D('0'), long: D('0') },
      },
      rsf: {
        cash: { short: D('0'), long: D('0') },
        bond_free: { short: D('0.05'), long: D('0.05') },
        bond_encumbered: { short: D('0.5'), long: D('0.5') },
        loan: { short: D('0.5'), long: D('0.85') },
        interbank_lend: { short: D('0.1'), long: D('0.3') },
      },
    },
    riskWeights: {
      ratings: { A: D('0.75'), B: D('1'), C: D('1.25'), D: D('1.5') },
      collateralAdj: {
        none: D('1'), equipment: D('0.9'), real_estate: D('0.8'), guarantee: D('0.9'), cash: D('0.2'),
      },
      interbank: D('0.3'),
      fxOpenPosition: D('1'),
    },
    loanTypes: {
      corporate: { label: 'Кредит предприятию', maxDays: 60, fee: D('0.005'), collaterals: ['none', 'equipment', 'real_estate', 'guarantee', 'cash'] },
      investment: { label: 'Инвестиционный кредит', maxDays: 90, fee: D('0.007'), collaterals: ['equipment', 'real_estate', 'guarantee', 'cash'] },
      small_business: { label: 'Кредит малому бизнесу', maxDays: 60, fee: D('0.008'), collaterals: ['none', 'equipment', 'guarantee', 'cash'] },
      consumer: { label: 'Потребительский кредит', maxDays: 60, fee: D('0.01'), collaterals: ['none', 'guarantee', 'cash'] },
      mortgage: { label: 'Ипотека', maxDays: 90, fee: D('0.004'), collaterals: ['real_estate'] },
    },
    pdPerMonth: { A: D('0.003'), B: D('0.01'), C: D('0.03'), D: D('0.08') },
    lgd: { none: D('0.6'), equipment: D('0.45'), real_estate: D('0.35'), guarantee: D('0.4'), cash: D('0.05') },
    maxRateByRating: { A: D('0.19'), B: D('0.23'), C: D('0.30'), D: D('0.40') },
    opexAnnualRate: D('0.025'),
    recoveryRate: D('0.5'),
    license: { carMin: D('0.04'), carDays: 2, emergencyDays: 5, minCapital: BN(50), minCapitalDays: 2 },
    inspection: { autoProbability: D('0.15'), fineMultiplier: 2, minViolations: 2 },
    riskThresholds: {
      concentrationHigh: D('0.30'), concentrationMedium: D('0.20'),
      lossHigh: D('0.10'), lossMedium: D('0.04'),
      interestShock: D('0.02'), fxShock: D('0.10'),
    },
    fx: { initialRate: D('12000') },
  };
}

/** Конфиг в JSON: Decimal сериализуются строками. */
export function configToJson(cfg: GameConfig): unknown {
  return JSON.parse(JSON.stringify(cfg));
}

/**
 * Накладывает частичные изменения `patch` (в том числе JSON из базы) на `base`.
 * Листья, которые в `base` — Decimal, превращаются обратно в Decimal.
 */
export function mergeConfig(base: GameConfig, patch: unknown): GameConfig {
  return merge(base, patch) as GameConfig;
}

function merge(base: unknown, patch: unknown): unknown {
  if (patch === undefined) return base;
  if (Decimal.isDecimal(base)) return D(patch as Decimal.Value);
  if (Array.isArray(base)) {
    if (!Array.isArray(patch)) return base;
    return patch.map((el, i) => (el && typeof el === 'object' && !Array.isArray(el) && base.length
      ? merge(base[Math.min(i, base.length - 1)], el)
      : el));
  }
  if (base && typeof base === 'object') {
    if (!patch || typeof patch !== 'object') return base;
    const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
    for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
      out[k] = k in out ? merge(out[k], v) : v;
    }
    return out;
  }
  return patch;
}
