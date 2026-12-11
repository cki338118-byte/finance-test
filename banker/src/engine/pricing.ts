import type Decimal from 'decimal.js';
import { computeNorms } from './norms';
import { D, ZERO } from './money';
import type { BankState, GameConfig, GameContext } from './types';

function bucketRate(buckets: { upToDays: number; rate: Decimal }[], termDays: number): Decimal {
  return (buckets.find((b) => termDays <= b.upToDays) ?? buckets[buckets.length - 1]).rate;
}

/** Базовая ставка инструмента до сдвига рынка и надбавок. */
export function baseRate(instrument: string, termDays: number | null, fx: boolean, cfg: GameConfig): Decimal {
  const r = cfg.rates;
  switch (instrument) {
    case 'current_account': return r.currentAccount;
    case 'deposit_retail': return fx ? r.fxDeposit : bucketRate(r.depositRetail, termDays ?? 0);
    case 'deposit_corp': return fx ? r.fxDeposit : bucketRate(r.depositCorp, termDays ?? 0);
    case 'bond_issue': return r.bondIssue;
    case 'repo': return r.repo;
    default: throw new Error(`Нет цены для инструмента ${instrument}`);
  }
}

/** Сколько нормативов банк сейчас нарушает (каждый — надбавка к цене привлечения). */
export function violatedNormsCount(bank: BankState, ctx: GameContext): number {
  return computeNorms(bank, ctx).filter((n) => !n.ok).length;
}

/**
 * Цена привлечения для банка: базовая ставка + сдвиг рынка + надбавка за каждый нарушенный норматив
 * («вкладчики требуют больше»; РЕПО обеспечено залогом, надбавки нет) и остаток дневного лимита.
 */
export function fundingQuote(
  bank: BankState,
  ctx: GameContext,
  instrument: string,
  termDays: number | null,
  fx: boolean,
  /** Число нарушенных нормативов, если уже посчитано (страница ставок спрашивает много цен подряд для одного состояния). */
  violatedNorms?: number,
): { rate: Decimal; limitLeftToday: Decimal | null } {
  const cfg = ctx.config;
  let rate = baseRate(instrument, termDays, fx, cfg).plus(ctx.market.baseShift);
  if (instrument !== 'repo') {
    const violated = violatedNorms ?? violatedNormsCount(bank, ctx);
    rate = rate.plus(cfg.rates.violationPremium.times(violated));
  }
  const dailyMax = cfg.limits.dailyRaise[instrument];
  let limitLeftToday: Decimal | null = null;
  if (dailyMax) {
    const raised = bank.deals
      .filter((d) => d.kind === instrument && d.startDay === ctx.day && d.counterpartyId !== 'regulator' && !d.meta.opening)
      .reduce((s, d) => s.plus(d.principal), ZERO);
    const left = dailyMax.times(ctx.market.depositCapacityFactor).minus(raised);
    limitLeftToday = left.gt(0) ? left : D(0);
  }
  return { rate, limitLeftToday };
}
