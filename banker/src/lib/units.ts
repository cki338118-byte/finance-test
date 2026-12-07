/**
 * Единицы ввода для игрока: суммы вводятся в млрд сумов, ставки — в процентах.
 * Преобразование точное (без чисел с плавающей точкой): строка в строку.
 */

const BN = 10n ** 9n;
const MAX_SUM = 10n ** 18n; // совпадает с верхней границей parseAmount на сервере

/** «2,5» → "2500000000". Не более 3 знаков после запятой, больше нуля, не больше 1e18 сумов; иначе null. */
export function billionsToSum(input: string): string | null {
  const m = /^(\d{1,12})(?:[.,](\d{1,3}))?$/.exec(input.trim());
  if (!m) return null;
  const whole = BigInt(m[1]);
  const frac = BigInt((m[2] ?? '').padEnd(3, '0'));
  const total = whole * BN + frac * 10n ** 6n;
  if (total <= 0n || total > MAX_SUM) return null;
  return total.toString();
}

/** «22,5» → "0.225". Больше 0 и меньше 100 процентов, не более 4 знаков после запятой; иначе null. */
export function percentToRate(input: string): string | null {
  const m = /^(\d{1,3})(?:[.,](\d{1,4}))?$/.exec(input.trim());
  if (!m) return null;
  const units = BigInt(m[1]) * 10000n + BigInt((m[2] ?? '').padEnd(4, '0')); // проценты × 10 000
  if (units <= 0n || units >= 1000000n) return null;
  const digits = units.toString().padStart(7, '0'); // доля × 1 000 000
  const rate = `${digits.slice(0, digits.length - 6)}.${digits.slice(-6)}`.replace(/0+$/, '').replace(/\.$/, '');
  return rate;
}

export const TERM_MIN = 1;
