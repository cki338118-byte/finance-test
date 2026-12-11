import type Decimal from 'decimal.js';
import { formatSum } from '../lib/format';
import { findGaps, forecastCash, gapMessage } from './calendar';
import { balanceOf } from './ledger';
import { D, ZERO } from './money';
import { capitalOf, computeNorms, requiredReserves } from './norms';
import { earningsReport } from './pnl';
import type { BankState, CashFlow, GameContext, Warning } from './types';

export type Status = 'green' | 'yellow' | 'red';
export interface Kpi { key: string; label: string; value: Decimal; status: Status; /** ключ глоссария «Что это значит?» */ help: string }

const DEPOSIT_KINDS = ['deposit_retail', 'deposit_corp', 'current_account'];

/** Главная страница банка: девять крупных показателей, ближайшие платежи, предупреждения и три ответа. */
export function dashboard(bank: BankState, ctx: GameContext): {
  kpis: Kpi[]; upcoming: CashFlow[]; alerts: Warning[]; threeAnswers: { money: string; earned: string; problems: string };
} {
  const cash = balanceOf(bank, 'CASH');
  const required = requiredReserves(bank, ctx);
  const free = cash.minus(required);
  const norms = computeNorms(bank, ctx);
  const car = norms.find((n) => n.key === 'car')!;
  const large = norms.find((n) => n.key === 'large_exposure')!;
  const violated = norms.filter((n) => !n.ok);
  const earn = earningsReport(bank, ctx);
  const capital = capitalOf(bank);

  const week = forecastCash(bank, ctx, ctx.day, ctx.day + 6);
  const gaps = findGaps(forecastCash(bank, ctx, ctx.day, ctx.totalDays));
  const upcoming = week
    .flatMap((d) => [...d.inflows, ...d.outflows])
    .sort((a, b) => a.dueDay - b.dueDay);
  const outflows7 = week.reduce((s, d) => d.outflows.reduce((x, f) => x.plus(f.amount), s), ZERO);

  const carTight = car.value !== null && car.value.lt(car.limit.times('1.1'));
  const minCap = ctx.config.license.minCapital;
  const capBelowMin = minCap.gt(0) && capital.lt(minCap);
  const capNearMin = minCap.gt(0) && !capBelowMin && capital.lt(minCap.times('1.15'));
  const gapSoon = gaps.some((g) => g.startDay <= ctx.day + 6);
  const profitStatus = (v: Decimal): Status => (v.lt(0) ? 'red' : 'green');
  const sumKinds = (kinds: string[]) => bank.deals
    .filter((d) => d.status === 'active' && kinds.includes(d.kind))
    .reduce((s, d) => s.plus(d.principal), ZERO);

  const kpis: Kpi[] = [
    { key: 'total_cash', label: 'Общие деньги банка', value: cash, status: cash.lt(0) ? 'red' : free.lt(0) ? 'yellow' : 'green', help: 'total_cash' },
    { key: 'free_cash', label: 'Свободные деньги', value: free, status: free.lt(0) ? 'red' : 'green', help: 'free_cash' },
    { key: 'equity', label: 'Собственный капитал', value: capital, status: capital.lte(0) || !car.ok || capBelowMin ? 'red' : carTight || capNearMin ? 'yellow' : 'green', help: 'equity' },
    { key: 'deposits', label: 'Сумма депозитов', value: sumKinds(DEPOSIT_KINDS), status: 'green', help: 'deposits' },
    { key: 'loans', label: 'Выданные кредиты', value: sumKinds(['loan']), status: large.ok ? 'green' : 'red', help: 'loans' },
    { key: 'month_profit', label: 'Прибыль за месяц', value: earn.monthProfit, status: profitStatus(earn.monthProfit), help: 'month_profit' },
    { key: 'total_profit', label: 'Прибыль за игру', value: earn.netProfit, status: profitStatus(earn.netProfit), help: 'total_profit' },
    { key: 'upcoming', label: 'Предстоящие выплаты (7 дней)', value: outflows7, status: gapSoon ? 'red' : gaps.length ? 'yellow' : 'green', help: 'upcoming' },
    { key: 'violations', label: 'Нарушенные нормативы', value: D(violated.length), status: violated.length >= 2 ? 'red' : violated.length === 1 ? 'yellow' : 'green', help: 'violations' },
  ];

  const alerts: Warning[] = [];
  if (bank.status === 'revoked') alerts.push({ code: 'revoked', severity: 'danger', message: 'Лицензия банка отозвана. Операции остановлены.' });
  if (bank.status === 'active' && (capBelowMin || capNearMin)) {
    const lic = ctx.config.license;
    alerts.push(capBelowMin
      ? {
        code: 'min_capital', severity: 'danger',
        message: `Собственный капитал банка (${formatSum(capital)}) ниже минимального — ${formatSum(minCap)}. Если так будет ${lic.minCapitalDays} дн. подряд, лицензию отзовут.`
          + (bank.lowCapitalStreak > 0 ? ` Уже ${bank.lowCapitalStreak} дн. подряд.` : ''),
      }
      : {
        code: 'min_capital', severity: 'warn',
        message: `Собственный капитал банка (${formatSum(capital)}) близок к минимальному — ${formatSum(minCap)}. Ниже минимума лицензию отзовут через ${lic.minCapitalDays} дн.`,
      });
  }
  for (const g of gaps) alerts.push({ code: 'gap', severity: 'danger', message: gapMessage(g, ctx) });
  for (const n of violated) alerts.push({ code: `norm_${n.key}`, severity: 'warn', message: n.message });

  const monthWord = earn.monthProfit.gte(0) ? 'заработал' : 'потерял';
  return {
    kpis, upcoming, alerts,
    threeAnswers: {
      money: `Всего у банка ${formatSum(cash)}, из них свободно ${formatSum(free)}.`,
      earned: `За месяц банк ${monthWord} ${formatSum(earn.monthProfit.abs())}, за всю игру — ${formatSum(earn.netProfit)}.`,
      problems: alerts.length === 0
        ? 'Всё хорошо: платежи обеспечены, нормативы соблюдаются.'
        : `Есть проблемы: ${alerts.length}. Главная — ${alerts[0].message}`,
    },
  };
}
