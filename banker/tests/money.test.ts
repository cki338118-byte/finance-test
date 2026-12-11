import { describe, expect, test } from 'vitest';
import { BN, D, ZERO, parseAmount, round2, sum } from '../src/engine/money';

describe('money', () => {
  test('BN(2.5) = 2 500 000 000', () => {
    expect(BN('2.5').toFixed(0)).toBe('2500000000');
  });

  test('round2 округляет половину вверх', () => {
    expect(round2(D('1.005')).toFixed(2)).toBe('1.01');
    expect(round2(D('1.004')).toFixed(2)).toBe('1.00');
    expect(round2(D('-1.005')).toFixed(2)).toBe('-1.01');
  });

  test('sum складывает точно, без дрейфа плавающей точки', () => {
    expect(sum([D('0.1'), D('0.2')]).toFixed(2)).toBe('0.30');
    expect(sum([]).eq(ZERO)).toBe(true);
  });

  test('parseAmount принимает корректные суммы', () => {
    expect(parseAmount('100.50')?.toFixed(2)).toBe('100.50');
    expect(parseAmount(D(5))?.toFixed(2)).toBe('5.00');
    expect(parseAmount(12)?.toFixed(2)).toBe('12.00');
  });

  test('parseAmount отклоняет абсурдно большие суммы (больше 1e18), которые не поместились бы в базу', () => {
    expect(parseAmount('1e18')?.toFixed(0)).toBe('1000000000000000000');
    for (const huge of ['1e19', '1e30', D('1e25'), 1e21]) expect(parseAmount(huge as never)).toBeNull();
  });

  test('parseAmount отклоняет мусор, ноль, минус и лишние знаки', () => {
    for (const bad of ['abc', '', '-5', '0', '1.005', NaN, null, undefined, Infinity, {}]) {
      expect(parseAmount(bad as unknown)).toBeNull();
    }
  });
});
