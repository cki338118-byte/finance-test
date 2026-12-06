import type Decimal from 'decimal.js';
import { round2 } from './money';

export const DAYS_IN_YEAR = 365;

/** Срок сделки в днях, включительно: привлечено 1-го, возврат 21-го → 21 день. */
export function termDays(startDay: number, maturityDay: number): number {
  return maturityDay - startDay + 1;
}

/** Простые проценты на базе 365 дней: сумма × ставка × дни / 365, округление до тийинов. */
export function interestForDays(principal: Decimal, rate: Decimal, days: number): Decimal {
  if (days <= 0) return principal.times(0);
  return round2(principal.times(rate).times(days).div(DAYS_IN_YEAR));
}
