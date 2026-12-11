import { describe, expect, test } from 'vitest';
import { defaultOptions, mergeOptions } from '../src/engine/gameOptions';

describe('параметры игры', () => {
  test('по умолчанию: случайных дефолтов нет, автопроверки и рейтинг включены', () => {
    expect(defaultOptions()).toEqual({ randomDefaults: false, autoInspection: true, showRating: true, depositInsurance: false });
  });

  test('mergeOptions берёт только известные булевы ключи', () => {
    const base = defaultOptions();
    expect(mergeOptions(base, { randomDefaults: true, showRating: false })).toEqual({ randomDefaults: true, autoInspection: true, showRating: false, depositInsurance: false });
    expect(mergeOptions(base, { randomDefaults: 'yes', autoInspection: 0, hack: true })).toEqual(base);
    expect(mergeOptions(base, null)).toEqual(base);
    expect(mergeOptions(base, [true])).toEqual(base);
    expect(mergeOptions(base, 'abc')).toEqual(base);
  });

  test('mergeOptions не меняет исходный объект и не принимает «__proto__»', () => {
    const base = defaultOptions();
    const out = mergeOptions(base, JSON.parse('{"__proto__": {"randomDefaults": true}, "showRating": false}'));
    expect(base.showRating).toBe(true);
    expect(out.showRating).toBe(false);
    expect(({} as Record<string, unknown>).randomDefaults).toBeUndefined();
  });
});
