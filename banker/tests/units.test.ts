import { describe, expect, test } from 'vitest';
import { billionsToSum, percentToRate } from '../src/lib/units';

describe('млрд → суммы', () => {
  test('запятая и точка, целые и дробные', () => {
    expect(billionsToSum('2,5')).toBe('2500000000');
    expect(billionsToSum('2.5')).toBe('2500000000');
    expect(billionsToSum('200')).toBe('200000000000');
    expect(billionsToSum(' 0,001 ')).toBe('1000000');
    expect(billionsToSum('0,5')).toBe('500000000');
    expect(billionsToSum('1000000000')).toBe('1000000000000000000');
  });

  test('отказ: пусто, мусор, ноль, минус, больше трёх знаков, экспонента, слишком много', () => {
    for (const bad of ['', ' ', 'abc', '-1', '0', '0,000', '1,2345', '1e3', '1,2,3', '2 000', ',5', '5,', '1000000001', '99999999999999999999']) {
      expect(billionsToSum(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe('проценты → доля', () => {
  test('основные случаи', () => {
    expect(percentToRate('22,5')).toBe('0.225');
    expect(percentToRate('18')).toBe('0.18');
    expect(percentToRate('0,5')).toBe('0.005');
    expect(percentToRate('99,99')).toBe('0.9999');
    expect(percentToRate(' 7.25 ')).toBe('0.0725');
  });

  test('отказ: ноль, сто и больше, мусор, больше четырёх знаков', () => {
    for (const bad of ['0', '0,0', '100', '101', '-5', 'x', '', '1,23456', '1e1']) {
      expect(percentToRate(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});
