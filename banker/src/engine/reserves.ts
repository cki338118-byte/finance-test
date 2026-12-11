import type Decimal from 'decimal.js';
import { ZERO, round2 } from './money';
import type { BankState, Day, GameContext } from './types';

const DEPOSIT_KINDS = new Set(['deposit_retail', 'deposit_corp', 'current_account']);

/**
 * Обязательные резервы: 4% по сумовым и 7% по валютным депозитам (ставки из настроек).
 * С параметром `day` — после платежей этого дня (вернувшиеся депозиты уже не считаются).
 */
export function requiredReserves(bank: BankState, ctx: GameContext, day?: Day): Decimal {
  const { uzs, fx } = ctx.config.reserveRates;
  let total = ZERO;
  for (const d of bank.deals) {
    if (d.status !== 'active' || !DEPOSIT_KINDS.has(d.kind)) continue;
    if (day !== undefined && d.maturityDay !== null && d.maturityDay <= day) continue;
    total = total.plus(d.principal.times(d.fxUsd ? fx : uzs));
  }
  return round2(total);
}
