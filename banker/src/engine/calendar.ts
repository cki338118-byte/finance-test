import type Decimal from 'decimal.js';
import { formatSum, dayOrdinal } from '../lib/format';
import { KIND_RU, projectedInterestFlow, unpaidInterest } from './deals';
import { balanceOf, balanceSheet, findDeal } from './ledger';
import { ZERO, round2 } from './money';
import { requiredReserves } from './reserves';
import type { BankState, CashFlow, Day, GameContext } from './types';

export interface DayForecast {
  day: Day; opening: Decimal; inflows: CashFlow[]; outflows: CashFlow[]; net: Decimal; closing: Decimal;
  belowReserve: boolean; topOutflowCause: string;
}
export interface CashGap {
  startDay: Day; endDay: Day; maxShortfall: Decimal; shortfallByDay: { day: Day; shortfall: Decimal }[]; cause: string;
}

/** Сумма платежа по текущим условиям сделки (а не по устаревшей записи в потоке). */
function resolveAmount(bank: BankState, ctx: GameContext, f: CashFlow): Decimal {
  const deal = f.dealId ? findDeal(bank, f.dealId) : undefined;
  if (!deal) return f.amount;
  if (f.kind === 'principal') return deal.principal;
  if (f.kind === 'interest') return deal.status === 'active' ? projectedInterestFlow(deal, f.dueDay, ctx) : unpaidInterest(deal);
  return f.amount;
}

/** Ориентировочные расходы на содержание банка: платёж в последний день каждого месяца. */
function projectOpex(bank: BankState, ctx: GameContext, start: Day, end: Day): CashFlow[] {
  const rate = ctx.config.opexAnnualRate;
  if (rate.isZero()) return [];
  const dim = ctx.config.daysInMonth;
  const assets = balanceSheet(bank).assets;
  const out: CashFlow[] = [];
  for (let monthEnd = Math.ceil(start / dim) * dim; monthEnd <= end; monthEnd += dim) {
    const days = monthEnd - Math.max(start, monthEnd - dim + 1) + 1;
    let amount = round2(assets.times(rate).times(days).div(365));
    if (monthEnd === Math.ceil(start / dim) * dim) amount = amount.plus(balanceOf(bank, 'OPEX_PAYABLE'));
    if (amount.lte(0)) continue;
    out.push({
      id: `opex-${monthEnd}`, bankId: bank.id, dealId: null, dueDay: monthEnd, kind: 'opex', direction: 'out',
      amount, status: 'scheduled', memo: 'Операционные расходы (ориентировочно)', paidDay: null,
    });
  }
  return out;
}

function causeOf(bank: BankState, f: CashFlow): string {
  if (f.kind === 'opex') return 'оплаты операционных расходов';
  if (f.kind === 'interest') return 'выплаты процентов';
  const deal = f.dealId ? findDeal(bank, f.dealId) : undefined;
  return deal ? KIND_RU[deal.kind].cause : 'платежа';
}

/**
 * Прогноз остатка денег по дням. Начинается с денег на утро текущего дня (операции дня уже проведены);
 * за день сначала считаются поступления, потом выплаты, остаток — по нетто дня.
 */
export function forecastCash(bank: BankState, ctx: GameContext, fromDay: Day, toDay: Day): DayForecast[] {
  const start = ctx.day;
  const end = Math.max(toDay, start);
  const byDay = new Map<Day, CashFlow[]>();
  const push = (f: CashFlow) => {
    const arr = byDay.get(f.dueDay) ?? [];
    arr.push(f);
    byDay.set(f.dueDay, arr);
  };
  for (const f of bank.flows) {
    if (f.status === 'scheduled' && f.dueDay >= start && f.dueDay <= end) push({ ...f, amount: resolveAmount(bank, ctx, f) });
  }
  for (const f of projectOpex(bank, ctx, start, end)) push(f);

  const result: DayForecast[] = [];
  let cash = balanceOf(bank, 'CASH');
  for (let day = start; day <= end; day++) {
    const flows = byDay.get(day) ?? [];
    const inflows = flows.filter((f) => f.direction === 'in');
    const outflows = flows.filter((f) => f.direction === 'out');
    const net = inflows.reduce((s, f) => s.plus(f.amount), ZERO).minus(outflows.reduce((s, f) => s.plus(f.amount), ZERO));
    const opening = cash;
    cash = cash.plus(net);
    if (day >= fromDay) {
      const top = outflows.reduce<CashFlow | null>((m, f) => (!m || f.amount.gt(m.amount) ? f : m), null);
      result.push({
        day, opening, inflows, outflows, net, closing: cash,
        belowReserve: cash.lt(requiredReserves(bank, ctx, day)),
        topOutflowCause: top ? causeOf(bank, top) : '',
      });
    }
  }
  return result;
}

/** Периоды подряд идущих дней с отрицательным остатком — кассовые разрывы. */
export function findGaps(forecast: DayForecast[]): CashGap[] {
  const gaps: CashGap[] = [];
  let cur: CashGap | null = null;
  for (const d of forecast) {
    if (d.closing.lt(0)) {
      const shortfall = d.closing.neg();
      if (!cur) {
        cur = { startDay: d.day, endDay: d.day, maxShortfall: shortfall, shortfallByDay: [], cause: d.topOutflowCause || 'платежа' };
        gaps.push(cur);
      }
      cur.endDay = d.day;
      if (shortfall.gt(cur.maxShortfall)) cur.maxShortfall = shortfall;
      cur.shortfallByDay.push({ day: d.day, shortfall });
    } else {
      cur = null;
    }
  }
  return gaps;
}

export function gapMessage(gap: CashGap, ctx: GameContext): string {
  const first = gap.shortfallByDay[0].shortfall;
  return `ОПАСНОСТЬ! ${dayOrdinal(gap.startDay, ctx.config.daysInMonth)} вашему банку не хватит ${formatSum(first)} для ${gap.cause}.`;
}

/** Календарь: день, неделя, месяц или весь остаток игры. Разрывы ищутся по всему календарю. */
export function calendarView(
  bank: BankState,
  ctx: GameContext,
  mode: 'day' | 'week' | 'month' | 'game',
  anchorDay?: Day,
): { days: DayForecast[]; gaps: CashGap[] } {
  const anchor = anchorDay ?? ctx.day;
  const dim = ctx.config.daysInMonth;
  let from: Day;
  let to: Day;
  switch (mode) {
    case 'day': from = anchor; to = anchor; break;
    case 'week': from = anchor; to = anchor + 6; break;
    case 'month': from = Math.floor((anchor - 1) / dim) * dim + 1; to = from + dim - 1; break;
    default: from = ctx.day; to = ctx.totalDays;
  }
  from = Math.max(from, ctx.day);
  const full = forecastCash(bank, ctx, ctx.day, Math.max(ctx.totalDays, to));
  return { days: full.filter((d) => d.day >= from && d.day <= to), gaps: findGaps(full) };
}
