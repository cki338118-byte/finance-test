import type Decimal from 'decimal.js';
import { bondPrice, govYield } from './assets';
import { projectedAccrual } from './deals';
import { balanceSheet } from './ledger';
import { ZERO, round2 } from './money';
import type { BankState, Day, GameContext } from './types';

/**
 * Прогноз прибыли к концу дня `untilDay`, если ничего не менять: уже заработанное + проценты по действующим
 * сделкам + переоценка облигаций + возврат резервов погашенных кредитов − расходы на содержание банка.
 */
export function projectProfit(bank: BankState, ctx: GameContext, untilDay: Day): Decimal {
  const bs = balanceSheet(bank);
  let profit = bs.profit;
  for (const d of bank.deals) {
    if (d.status !== 'active') continue;
    if (d.kind === 'bond_holding') {
      const rem = Math.max((d.maturityDay as Day) - untilDay, 0);
      profit = profit.plus(bondPrice(d.principal, govYield(ctx, rem), rem).minus(d.carrying));
      continue;
    }
    const delta = projectedAccrual(d, untilDay).minus(d.accrued);
    profit = d.side === 'asset' ? profit.plus(delta) : profit.minus(delta);
    if (d.kind === 'loan' && d.maturityDay !== null && d.maturityDay <= untilDay) {
      profit = profit.plus((d.meta.provision as Decimal | undefined) ?? ZERO);
    }
  }
  const days = Math.max(0, untilDay - ctx.day + 1);
  return profit.minus(round2(bs.assets.times(ctx.config.opexAnnualRate).times(days).div(365)));
}
