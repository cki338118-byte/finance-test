import { describe, expect, test } from 'vitest';
import { defaultBorrowers, createInitialBank } from '../src/engine/seed';
import { defaultConfig } from '../src/engine/config';
import { GLOSSARY } from '../src/lib/glossary';
import { buildFinance, buildOverview, buildRisks } from '../src/server/views';
import { makeCtx } from './helpers';

const KPIS = ['total_cash', 'free_cash', 'equity', 'deposits', 'loans', 'month_profit', 'total_profit', 'upcoming', 'violations'];
const NORMS = ['reserve', 'car', 'lcr', 'nsfr', 'hqla', 'large_exposure'];
const RISKS = ['liquidity', 'credit', 'interest', 'fx', 'concentration'];
const OTHER = ['roa', 'roe', 'nim', 'rating', 'collateral', 'expected_loss', 'interest_day', 'repo', 'interbank', 'bonds', 'reserve_required', 'accrued', 'extension'];

describe('словарь «Что это значит?»', () => {
  test('есть девять показателей, шесть нормативов, пять рисков и остальные термины', () => {
    for (const k of [...KPIS, ...NORMS, ...RISKS, ...OTHER]) expect(GLOSSARY[k], k).toBeDefined();
  });

  test('каждая запись: заголовок и короткий текст простыми словами', () => {
    for (const [key, g] of Object.entries(GLOSSARY)) {
      expect(g.title.length, key).toBeGreaterThan(2);
      expect(g.text.length, key).toBeGreaterThan(40);
      expect(g.text.length, `${key}: не длиннее 280 знаков`).toBeLessThanOrEqual(280);
      expect(g.text, `${key}: без формул`).not.toMatch(/[=×÷*^]/);
      expect(g.text, `${key}: без дробей через косую черту`).not.toMatch(/\S\s*\/\s*\S/);
      expect(g.text, `${key}: английские аббревиатуры только в заголовке`).not.toMatch(/\b(CAR|LCR|NSFR|HQLA|ROA|ROE|NIM)\b/);
      expect(g.text, key).toMatch(/[а-яё]/i);
      expect(g.text.trim().endsWith('.'), `${key}: заканчивается точкой`).toBe(true);
    }
  });

  test('аббревиатуры допускаются в заголовке только в скобках после русского названия', () => {
    for (const [key, g] of Object.entries(GLOSSARY)) {
      const abbr = g.title.match(/\b(CAR|LCR|NSFR|HQLA|ROA|ROE|NIM)\b/);
      if (abbr) expect(g.title, key).toMatch(/^[А-Яа-яЁё][^()]*\([A-Z]+\)$/);
    }
  });

  test('все ключи пояснений, которые отдаёт сервер (показатели, нормативы), есть в словаре', () => {
    const ctx = makeCtx({ config: defaultConfig(), borrowers: defaultBorrowers() });
    const bank = createInitialBank(ctx, { id: 'b1', name: 'Альфа', variant: 0 });
    for (const k of buildOverview(bank, ctx).kpis) expect(GLOSSARY[k.help], k.help).toBeDefined();
    for (const n of buildFinance(bank, ctx).norms) expect(GLOSSARY[n.help], n.help).toBeDefined();
    for (const r of buildRisks(bank, ctx).risks) expect(GLOSSARY[r.key], r.key).toBeDefined();
  });
});
