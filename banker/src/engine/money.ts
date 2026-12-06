import Decimal from 'decimal.js';

// Деньги — только Decimal. Глобальные настройки точности и округления для всего движка.
Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export type Money = Decimal;

/** Верхняя граница любой пользовательской суммы: 1e18 сумов (миллиард млрд). */
export const MAX_AMOUNT = new Decimal('1e18');

/** Создаёт Decimal; бросает исключение на нечисловых значениях (включая NaN). */
export function D(v: Decimal.Value): Decimal {
  const d = new Decimal(v);
  if (d.isNaN()) throw new Error('Некорректное число');
  return d;
}

export const ZERO: Decimal = new Decimal(0);

/** Млрд сумов → суммы. */
export const BN = (billions: Decimal.Value): Decimal => D(billions).times(1e9);

/** Округление до тийинов (2 знака), половина вверх. */
export const round2 = (x: Decimal): Decimal => x.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

export const sum = (xs: Decimal[]): Decimal => xs.reduce((a, b) => a.plus(b), ZERO);

/**
 * Разбирает пользовательскую сумму. Возвращает null, если это не число, число не положительное,
 * в нём больше 2 знаков после запятой или оно больше MAX_AMOUNT.
 */
export function parseAmount(v: unknown): Decimal | null {
  let d: Decimal;
  try {
    if (Decimal.isDecimal(v)) d = v as Decimal;
    else if (typeof v === 'string') {
      if (v.trim() === '') return null;
      d = new Decimal(v.trim());
    } else if (typeof v === 'number') d = new Decimal(v);
    else return null;
  } catch {
    return null;
  }
  if (!d.isFinite() || d.lte(0)) return null;
  if (d.decimalPlaces() > 2) return null;
  if (d.gt(MAX_AMOUNT)) return null; // не помещается в numeric(24,2) в базе и не имеет смысла в игре
  return d;
}
