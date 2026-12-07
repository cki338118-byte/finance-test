import { findGaps, forecastCash } from '../engine/calendar';
import { dashboard } from '../engine/dashboard';
import { balanceOf } from '../engine/ledger';
import { computeNorms } from '../engine/norms';
import type { BankState, Day, GameContext } from '../engine/types';
import { dayLabel } from '../lib/format';
import type { AdminBankRow, TrafficLevel } from '../lib/admin-types';
import { m } from './views';

/**
 * Светофор банка для преподавателя: красный — лицензия отозвана, или кассовый разрыв в ближайшие 7 дней (включая сегодня),
 * или два нарушения и больше; жёлтый — одно нарушение или разрыв позже; иначе зелёный.
 */
export function trafficOf(p: { revoked: boolean; gapDay: Day | null; today: Day; violations: number }): TrafficLevel {
  if (p.revoked || p.violations >= 2 || (p.gapDay !== null && p.gapDay <= p.today + 6)) return 'red';
  if (p.violations === 1 || p.gapDay !== null) return 'yellow';
  return 'green';
}

/** Таблица всех банков игры: те же функции и те же цифры, что на экранах игрока. */
export function buildAdminBanks(banks: BankState[], ctx: GameContext): AdminBankRow[] {
  return banks.map((bank) => {
    const kpis = dashboard(bank, ctx).kpis;
    const kpi = (key: string) => m(kpis.find((k) => k.key === key)!.value);
    const norms = computeNorms(bank, ctx);
    const gap = findGaps(forecastCash(bank, ctx, ctx.day, ctx.totalDays))[0] ?? null;
    const violations = norms.filter((n) => !n.ok).length;
    return {
      id: bank.id, name: bank.name, status: bank.status,
      traffic: trafficOf({ revoked: bank.status === 'revoked', gapDay: gap ? gap.startDay : null, today: ctx.day, violations }),
      capital: kpi('equity'), monthProfit: kpi('month_profit'), totalProfit: kpi('total_profit'),
      deposits: kpi('deposits'), loans: kpi('loans'), freeCash: kpi('free_cash'),
      violations, fines: m(balanceOf(bank, 'EXP_FINES')),
      nextGap: gap ? { day: gap.startDay, dayLabel: dayLabel(gap.startDay, ctx.config.daysInMonth), shortfall: m(gap.shortfallByDay[0].shortfall) } : null,
      norms: norms.map((n) => ({ key: n.key, label: n.label, ok: n.ok })),
    };
  });
}
