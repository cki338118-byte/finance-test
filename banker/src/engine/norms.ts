import Decimal from 'decimal.js';
import { formatSum } from '../lib/format';
import { forecastCash } from './calendar';
import { balanceOf, balanceSheet, profitBetween } from './ledger';
import { D, ZERO, round2 } from './money';
import { requiredReserves } from './reserves';
import type {
  BankState, Deal, GameConfig, GameContext, NormKey, NormResult, Snapshot,
} from './types';

export { requiredReserves };

const NORM_CONFIG_KEY = {
  reserve: 'reserve', car: 'car', lcr: 'lcr', nsfr: 'nsfr', hqla: 'hqla', large_exposure: 'largeExposure',
} as const;

const LABELS: Record<NormKey, string> = {
  reserve: 'Обязательные резервы',
  car: 'Достаточность капитала',
  lcr: 'Деньги для выплат на 30 дней (LCR)',
  nsfr: 'Устойчивое фондирование (NSFR)',
  hqla: 'Доля быстро продаваемых активов',
  large_exposure: 'Крупные кредиты одному заёмщику',
};

/** Собственный капитал банка: уставный + нераспределённая прибыль + прибыль периода. */
export function capitalOf(bank: BankState): Decimal {
  const bs = balanceSheet(bank);
  return bs.equity.plus(bs.profit);
}

const activeDeals = (bank: BankState, pred: (d: Deal) => boolean): Deal[] =>
  bank.deals.filter((d) => d.status === 'active' && pred(d));
const sumOf = (deals: Deal[], f: (d: Deal) => Decimal): Decimal => deals.reduce((s, d) => s.plus(f(d)), ZERO);
const encumberedOf = (lot: Deal): Decimal => (lot.meta.encumbered as Decimal | undefined) ?? ZERO;
/** Часть балансовой стоимости лота, не заложенная по РЕПО. */
const freeCarrying = (lot: Deal): Decimal =>
  lot.principal.isZero() ? ZERO : round2(lot.carrying.times(lot.principal.minus(encumberedOf(lot))).div(lot.principal));

/** Высоколиквидные активы: деньги + незаложенные гособлигации (по балансовой стоимости). */
export function highLiquidAssets(bank: BankState, _ctx?: GameContext): Decimal {
  return balanceOf(bank, 'CASH').plus(sumOf(activeDeals(bank, (d) => d.kind === 'bond_holding'), freeCarrying));
}

/** Активы, взвешенные на риск (упрощённо: по рейтингу заёмщика и обеспечению + открытая валютная позиция). */
export function riskWeightedAssets(bank: BankState, ctx: GameContext): Decimal {
  const w = ctx.config.riskWeights;
  let rwa = ZERO;
  for (const d of activeDeals(bank, (x) => x.kind === 'loan')) {
    const rating = (d.meta.rating as string) ?? 'B';
    const coll = (d.meta.collateral as string) ?? 'none';
    rwa = rwa.plus(d.principal.times(w.ratings[rating as keyof typeof w.ratings] ?? D(1)).times(w.collateralAdj[coll] ?? D(1)));
  }
  rwa = rwa.plus(sumOf(activeDeals(bank, (d) => d.kind === 'interbank_lend'), (d) => d.principal).times(w.interbank));
  const fxAssets = sumOf(activeDeals(bank, (d) => d.side === 'asset' && d.fxUsd !== null), (d) => d.fxUsd!.times(ctx.fxRate));
  const fxLiab = sumOf(activeDeals(bank, (d) => d.side === 'liability' && d.fxUsd !== null), (d) => d.fxUsd!.times(ctx.fxRate));
  return round2(rwa.plus(fxAssets.minus(fxLiab).abs().times(w.fxOpenPosition)));
}

function residualFactor(deal: Deal, ctx: GameContext, table: Record<string, { short: Decimal; long: Decimal }>, key: string): Decimal {
  const f = table[key];
  if (!f) return ZERO;
  const residual = deal.maturityDay === null ? Infinity : deal.maturityDay - ctx.day + 1;
  return residual > ctx.config.nsfr.longDays ? f.long : f.short;
}

function lcrParts(bank: BankState, ctx: GameContext): { outflows: Decimal; inflows: Decimal; net: Decimal } {
  const l = ctx.config.lcr;
  const days = forecastCash(bank, ctx, ctx.day, ctx.day + l.horizonDays - 1);
  let out = ZERO;
  let inn = ZERO;
  for (const d of days) {
    for (const f of d.outflows) out = out.plus(f.amount);
    for (const f of d.inflows) inn = inn.plus(f.amount);
  }
  out = out.plus(sumOf(activeDeals(bank, (d) => d.kind === 'current_account'), (d) => d.principal).times(l.runoffCurrent));
  const credited = Decimal.min(inn.times(l.inflowFactor), out.times(l.inflowCap));
  return { outflows: out, inflows: inn, net: out.minus(credited) };
}

export function computeNorms(bank: BankState, ctx: GameContext): NormResult[] {
  const cfg = ctx.config;
  const cash = balanceOf(bank, 'CASH');
  const capital = capitalOf(bank);
  const totalAssets = balanceSheet(bank).assets;
  const hqla = highLiquidAssets(bank, ctx);
  const results: NormResult[] = [];
  const make = (
    key: NormKey, value: Decimal | null, direction: 'min' | 'max', shortfall: Decimal, violatedText: string, forceBad = false,
  ): NormResult => {
    const c = cfg.norms[NORM_CONFIG_KEY[key]];
    const ok = !forceBad && shortfall.isZero();
    return {
      key, label: LABELS[key], value, limit: c.limit, direction, ok, shortfall: ok ? ZERO : shortfall, mode: c.mode,
      message: ok ? 'Норматив выполняется.' : violatedText,
    };
  };

  // 1. Обязательные резервы: деньги не меньше резерва
  const required = requiredReserves(bank, ctx);
  const resShort = required.minus(cash).gt(0) ? required.minus(cash) : ZERO;
  results.push(make('reserve', required.isZero() ? null : cash.div(required), 'min', resShort,
    `Денег меньше обязательных резервов: не хватает ${formatSum(resShort)}.`));

  // 2. CAR: капитал / активы с весом риска
  const rwa = riskWeightedAssets(bank, ctx);
  const needCapital = rwa.times(cfg.norms.car.limit);
  const carShort = needCapital.minus(capital).gt(0) ? needCapital.minus(capital) : ZERO;
  results.push(make('car', rwa.isZero() ? null : capital.div(rwa), 'min', rwa.isZero() ? ZERO : carShort,
    `Ваш банк нарушает норматив достаточности капитала: не хватает ${formatSum(carShort)} капитала.`));

  // 3. LCR: высоколиквидные активы / чистый отток за 30 дней
  const lcr = lcrParts(bank, ctx);
  const lcrNeed = lcr.net.times(cfg.norms.lcr.limit);
  const lcrShort = lcr.net.gt(0) && lcrNeed.minus(hqla).gt(0) ? lcrNeed.minus(hqla) : ZERO;
  results.push(make('lcr', lcr.net.gt(0) ? hqla.div(lcr.net) : null, 'min', lcrShort,
    `Денег и быстро продаваемых активов не хватает на выплаты ближайших 30 дней: не хватает ${formatSum(lcrShort)}.`));

  // 4. NSFR: устойчивое фондирование / необходимое
  const asfT = cfg.nsfr.asf;
  const rsfT = cfg.nsfr.rsf;
  let asf = capital.gt(0) ? capital.times(asfT.capital?.long ?? D(1)) : ZERO;
  for (const d of activeDeals(bank, (x) => x.side === 'liability')) asf = asf.plus(d.principal.times(residualFactor(d, ctx, asfT, d.kind)));
  let rsf = cash.times(rsfT.cash?.long ?? ZERO);
  for (const lot of activeDeals(bank, (x) => x.kind === 'bond_holding')) {
    const free = freeCarrying(lot);
    rsf = rsf.plus(free.times(rsfT.bond_free?.long ?? ZERO)).plus(lot.carrying.minus(free).times(rsfT.bond_encumbered?.long ?? ZERO));
  }
  for (const d of activeDeals(bank, (x) => x.kind === 'loan' || x.kind === 'interbank_lend')) {
    rsf = rsf.plus(d.principal.times(residualFactor(d, ctx, rsfT, d.kind === 'loan' ? 'loan' : 'interbank_lend')));
  }
  const nsfrNeed = rsf.times(cfg.norms.nsfr.limit);
  const nsfrShort = rsf.gt(0) && nsfrNeed.minus(asf).gt(0) ? nsfrNeed.minus(asf) : ZERO;
  results.push(make('nsfr', rsf.gt(0) ? asf.div(rsf) : null, 'min', nsfrShort,
    `Банк слишком сильно зависит от коротких денег: не хватает ${formatSum(nsfrShort)} устойчивого фондирования.`));

  // 5. Доля высоколиквидных активов
  const hqlaNeed = totalAssets.times(cfg.norms.hqla.limit);
  const hqlaShort = totalAssets.gt(0) && hqlaNeed.minus(hqla).gt(0) ? hqlaNeed.minus(hqla) : ZERO;
  results.push(make('hqla', totalAssets.gt(0) ? hqla.div(totalAssets) : null, 'min', hqlaShort,
    `Слишком мало денег и облигаций: не хватает ${formatSum(hqlaShort)} до минимальной доли.`));

  // 6. Крупный риск на одного заёмщика
  const exposure = new Map<string, Decimal>();
  for (const d of activeDeals(bank, (x) => x.kind === 'loan')) {
    const id = d.counterpartyId ?? '?';
    exposure.set(id, (exposure.get(id) ?? ZERO).plus(d.principal));
  }
  const capPos = capital.gt(0) ? capital : ZERO;
  const maxAllowed = capPos.times(cfg.norms.largeExposure.limit);
  let excess = ZERO;
  let maxExposure = ZERO;
  for (const v of exposure.values()) {
    if (v.gt(maxExposure)) maxExposure = v;
    if (v.gt(maxAllowed)) excess = excess.plus(v.minus(maxAllowed));
  }
  results.push(make('large_exposure', exposure.size && capital.gt(0) ? maxExposure.div(capital) : null, 'max', excess,
    `Слишком много кредитов одному заёмщику: превышение лимита на ${formatSum(excess)}.`));
  return results;
}

/** Штраф за один день нарушения: фиксированная часть + процент от размера нарушения. */
export function penaltyFor(r: NormResult, cfg: GameConfig): Decimal {
  if (r.ok) return ZERO;
  const f = cfg.norms[NORM_CONFIG_KEY[r.key]].fine;
  return round2(f.fixed.plus(r.shortfall.times(f.pct)));
}

export function snapshot(bank: BankState, ctx: GameContext): Snapshot {
  const cash = balanceOf(bank, 'CASH');
  const required = requiredReserves(bank, ctx);
  const dim = ctx.config.daysInMonth;
  const monthStart = Math.floor((ctx.day - 1) / dim) * dim + 1;
  return {
    cash, freeCash: cash.minus(required), reserveRequired: required, hqla: highLiquidAssets(bank, ctx),
    monthProfit: profitBetween(bank, monthStart, ctx.day), norms: computeNorms(bank, ctx),
  };
}

export function normImpact(before: NormResult[], after: NormResult[], cfg: GameConfig): {
  key: NormKey; before: Decimal | null; after: Decimal | null; violated: boolean; newViolation: boolean; finePerDay: Decimal;
}[] {
  return after.map((a) => {
    const b = before.find((x) => x.key === a.key);
    return {
      key: a.key, before: b ? b.value : null, after: a.value, violated: !a.ok,
      newViolation: !a.ok && (b ? b.ok : true), finePerDay: penaltyFor(a, cfg),
    };
  });
}

