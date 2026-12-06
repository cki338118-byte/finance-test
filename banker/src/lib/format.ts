import type Decimal from 'decimal.js';

const NBSP = ' ';
const MINUS = '−';

function group(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
}

/** «2,959», «200», «1 234,5»: дробная часть с запятой, без хвостовых нулей. */
function fmtNum(x: Decimal, digits: number): string {
  const fixed = x.abs().toDecimalPlaces(digits, 4).toFixed(digits);
  const [i, f = ''] = fixed.split('.');
  const frac = f.replace(/0+$/, '');
  return group(i) + (frac ? ',' + frac : '');
}

/** Сумма простыми словами: «2,959 млрд сумов», «850 млн сумов», «950 000 сумов». */
export function formatSum(x: Decimal): string {
  const neg = x.isNegative() && !x.isZero();
  const abs = x.abs();
  let body: string;
  if (abs.gte(1e9)) body = `${fmtNum(abs.div(1e9), 3)} млрд сумов`;
  else if (abs.gte(1e6)) body = `${fmtNum(abs.div(1e6), 1)} млн сумов`;
  else body = `${fmtNum(abs, 0)} сумов`;
  return (neg ? MINUS : '') + body;
}

/** Проценты: 0.18 → «18%», 0.185 → «18,5%». */
export function formatPercent(x: Decimal, digits = 1): string {
  const pct = x.times(100);
  const neg = pct.isNegative() && !pct.isZero();
  return (neg ? MINUS : '') + fmtNum(pct, digits) + '%';
}

/** Число месяца для игрового дня: день 21 → «21-го числа», день 55 → «25-го числа». */
export function dayOrdinal(day: number, daysInMonth = 30): string {
  const dom = ((day - 1) % daysInMonth) + 1;
  return `${dom}-го числа`;
}

/** Склонение по числу: plural(21, 'день', 'дня', 'дней') → 'день'. */
export function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

/** Подпись дня: «30-го числа»; для второго и следующих месяцев — «25-го числа (2-й месяц)». */
export function dayLabel(day: number, daysInMonth = 30): string {
  const month = Math.ceil(day / daysInMonth);
  const o = dayOrdinal(day, daysInMonth);
  return month <= 1 ? o : `${o} (${month}-й месяц)`;
}
