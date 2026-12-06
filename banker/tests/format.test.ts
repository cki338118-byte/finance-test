import { describe, expect, test } from 'vitest';
import { BN, D } from '../src/engine/money';
import { dayOrdinal, formatPercent, formatSum } from '../src/lib/format';

describe('format', () => {
  test('суммы в млрд, млн и суммах', () => {
    expect(formatSum(D('2958904109.59'))).toBe('2,959 млрд сумов');
    expect(formatSum(BN(200))).toBe('200 млрд сумов');
    expect(formatSum(D('850000000'))).toBe('850 млн сумов');
    expect(formatSum(D('950000'))).toBe('950\u00A0000 сумов');
    expect(formatSum(D(0))).toBe('0 сумов');
  });

  test('отрицательные суммы с настоящим минусом', () => {
    expect(formatSum(BN(-50))).toBe('−50 млрд сумов');
  });

  test('тысячи млрд разделяются пробелом', () => {
    expect(formatSum(BN(1234.5))).toBe('1 234,5 млрд сумов');
  });

  test('проценты', () => {
    expect(formatPercent(D('0.18'))).toBe('18%');
    expect(formatPercent(D('0.185'))).toBe('18,5%');
    expect(formatPercent(D('0.12345'), 2)).toBe('12,35%');
  });

  test('дата: число месяца', () => {
    expect(dayOrdinal(30)).toBe('30-го числа');
    expect(dayOrdinal(21)).toBe('21-го числа');
    expect(dayOrdinal(55)).toBe('25-го числа');
    expect(dayOrdinal(31)).toBe('1-го числа');
  });
});
