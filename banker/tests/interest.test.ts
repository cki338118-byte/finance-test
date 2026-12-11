import { describe, expect, test } from 'vitest';
import { BN, D } from '../src/engine/money';
import { DAYS_IN_YEAR, interestForDays, termDays } from '../src/engine/interest';

describe('interest', () => {
  test('пример из ТЗ: 200 млрд × 18% × 30 дней', () => {
    expect(interestForDays(BN(200), D('0.18'), 30).toFixed(2)).toBe('2958904109.59');
  });

  test('100 млрд × 16% × 21 день = 920 547 945,21', () => {
    expect(interestForDays(BN(100), D('0.16'), 21).toFixed(2)).toBe('920547945.21');
  });

  test('срок считается включительно', () => {
    expect(termDays(1, 21)).toBe(21);
    expect(termDays(1, 30)).toBe(30);
    expect(termDays(5, 5)).toBe(1);
  });

  test('база года — 365 дней', () => {
    expect(DAYS_IN_YEAR).toBe(365);
    expect(interestForDays(BN(365), D('1'), 1).toFixed(2)).toBe('1000000000.00');
  });

  test('нулевой срок или ставка дают ноль', () => {
    expect(interestForDays(BN(10), D('0.2'), 0).isZero()).toBe(true);
    expect(interestForDays(BN(10), D('0'), 10).isZero()).toBe(true);
  });
});
