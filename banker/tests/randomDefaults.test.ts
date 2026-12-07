import { describe, expect, test } from 'vitest';
import { defaultConfig } from '../src/engine/config';
import { D } from '../src/engine/money';
import { pickRandomDefaults } from '../src/engine/randomDefaults';
import { defaultBorrowers } from '../src/engine/seed';
import { makeCtx } from './helpers';

const ctxWith = (seed: number, pd: Partial<Record<'A' | 'B' | 'C' | 'D', string>> = {}) => {
  const config = defaultConfig();
  for (const [r, v] of Object.entries(pd)) config.pdPerMonth[r as 'A'] = D(v);
  return makeCtx({ config, borrowers: defaultBorrowers(), seed });
};
const none: ReadonlySet<string> = new Set();

describe('случайные дефолты заёмщиков', () => {
  test('результат зависит только от зерна игры, дня и заёмщика: повтор даёт то же самое, порядок — как в каталоге', () => {
    const c = ctxWith(7, { C: '0.9', D: '0.9' });
    const a = pickRandomDefaults(c, 5, none);
    expect(a.length).toBeGreaterThan(0);
    expect(pickRandomDefaults(c, 5, none)).toEqual(a);
    expect(pickRandomDefaults(ctxWith(7, { C: '0.9', D: '0.9' }), 5, none)).toEqual(a);
    expect(pickRandomDefaults(ctxWith(8, { C: '0.9', D: '0.9' }), 5, none)).not.toEqual(a);
    const order = c.borrowers.map((b) => b.id);
    expect([...a].sort((x, y) => order.indexOf(x) - order.indexOf(y))).toEqual(a);
  });

  test('вероятность в день = вероятность за месяц / дней в месяце: при 30 и больше дефолт каждый день, при 0 — никогда', () => {
    const always = ctxWith(1, { D: '30' });
    const dIds = always.borrowers.filter((b) => b.rating === 'D').map((b) => b.id);
    expect(dIds.length).toBeGreaterThan(0);
    for (let day = 1; day <= 40; day++) expect(pickRandomDefaults(always, day, none)).toEqual(expect.arrayContaining(dIds));
    const never = ctxWith(1, { A: '0', B: '0', C: '0', D: '0' });
    for (let day = 1; day <= 400; day++) expect(pickRandomDefaults(never, day, none)).toEqual([]);
  });

  test('уже упавшие заёмщики не падают второй раз', () => {
    const c = ctxWith(1, { D: '30' });
    const dIds = c.borrowers.filter((b) => b.rating === 'D').map((b) => b.id);
    expect(pickRandomDefaults(c, 3, new Set(dIds))).toEqual(expect.not.arrayContaining(dIds));
    expect(pickRandomDefaults(c, 3, new Set(dIds)).filter((id) => dIds.includes(id))).toEqual([]);
  });

  test('на длинной дистанции частота соответствует вероятности, а слабые заёмщики падают заметно чаще надёжных', () => {
    const c = ctxWith(42, { A: '0.03', B: '0.03', C: '0.3', D: '0.9' });
    const counts: Record<string, number> = { A: 0, B: 0, C: 0, D: 0 };
    const n = (r: string) => c.borrowers.filter((b) => b.rating === r).length;
    const rating = new Map(c.borrowers.map((b) => [b.id, b.rating]));
    const days = 3000;
    for (let day = 1; day <= days; day++) for (const id of pickRandomDefaults(c, day, none)) counts[rating.get(id)!]++;
    const expected = (r: 'A' | 'B' | 'C' | 'D', pd: number) => n(r) * days * (pd / 30);
    expect(counts.C).toBeGreaterThan(expected('C', 0.3) * 0.7);
    expect(counts.C).toBeLessThan(expected('C', 0.3) * 1.3);
    expect(counts.D).toBeGreaterThan(expected('D', 0.9) * 0.8);
    expect(counts.D).toBeLessThan(expected('D', 0.9) * 1.2);
    expect(counts.D).toBeGreaterThan(counts.A * 10);
  });
});
