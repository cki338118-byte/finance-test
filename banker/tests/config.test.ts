import { describe, expect, test } from 'vitest';
import Decimal from 'decimal.js';
import { configToJson, defaultConfig, mergeConfig } from '../src/engine/config';
import { D } from '../src/engine/money';
import { makeCtx, testConfig } from './helpers';

const RATINGS = ['A', 'B', 'C', 'D'] as const;

describe('defaultConfig', () => {
  test('нормативы по умолчанию совпадают с ТЗ', () => {
    const c = defaultConfig();
    expect(c.reserveRates.uzs.eq('0.04')).toBe(true);
    expect(c.reserveRates.fx.eq('0.07')).toBe(true);
    expect(c.norms.car.limit.eq('0.12')).toBe(true);
    expect(c.norms.lcr.limit.eq('1')).toBe(true);
    expect(c.norms.nsfr.limit.eq('1')).toBe(true);
    expect(c.norms.hqla.limit.eq('0.10')).toBe(true);
    expect(c.norms.largeExposure.limit.eq('0.25')).toBe(true);
    expect(c.interestDay).toBe(25);
    expect(c.daysInMonth).toBe(30);
  });

  test('все ставки в (0, 1)', () => {
    const c = defaultConfig();
    const check = (v: unknown, path: string) => {
      if (Decimal.isDecimal(v)) {
        expect(v.gt(0) && v.lt(1), `${path} = ${v}`).toBe(true);
      } else if (Array.isArray(v)) v.forEach((x, i) => check(x, `${path}[${i}]`));
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) check(x, `${path}.${k}`);
    };
    check(c.rates, 'rates');
  });

  test('для каждого рейтинга A–D есть PD, вес риска и максимальная ставка заёмщика', () => {
    const c = defaultConfig();
    for (const r of RATINGS) {
      expect(c.pdPerMonth[r], `pd ${r}`).toBeDefined();
      expect(c.riskWeights.ratings[r], `weight ${r}`).toBeDefined();
      expect(c.maxRateByRating[r], `max rate ${r}`).toBeDefined();
    }
  });

  test('каждый вызов возвращает независимую копию', () => {
    const a = defaultConfig();
    a.rates.repo = D('0.99');
    a.loanTypes.corporate.collaterals.push('x');
    const b = defaultConfig();
    expect(b.rates.repo.eq('0.15')).toBe(true);
    expect(b.loanTypes.corporate.collaterals).not.toContain('x');
  });

  test('конфиг переживает JSON-круг: configToJson → mergeConfig', () => {
    const base = defaultConfig();
    const json = JSON.parse(JSON.stringify(configToJson(base)));
    const back = mergeConfig(defaultConfig(), json);
    expect(back.rates.depositCorp[0].rate.eq(base.rates.depositCorp[0].rate)).toBe(true);
    expect(Decimal.isDecimal(back.norms.car.limit)).toBe(true);
    expect(back.norms.car.mode).toBe('allow');
  });

  test('mergeConfig применяет частичные изменения и не трогает остальное', () => {
    const c = mergeConfig(defaultConfig(), { rates: { repo: '0.2' }, norms: { car: { limit: '0.15', mode: 'forbid' } } });
    expect(c.rates.repo.eq('0.2')).toBe(true);
    expect(c.rates.interbankRef.eq('0.16')).toBe(true);
    expect(c.norms.car.limit.eq('0.15')).toBe(true);
    expect(c.norms.car.mode).toBe('forbid');
    expect(c.norms.car.fine.fixed.eq(D(0.5e9))).toBe(true);
  });
});

describe('test helpers', () => {
  test('testConfig даёт детерминированные ставки без опекса и комиссий', () => {
    const c = testConfig();
    expect(c.opexAnnualRate.isZero()).toBe(true);
    expect(c.loanTypes.corporate.fee.isZero()).toBe(true);
    expect(c.rates.depositCorp[0].rate.eq('0.16')).toBe(true);
  });

  test('makeCtx выдаёт уникальные id по порядку', () => {
    const ctx = makeCtx();
    expect([ctx.newId(), ctx.newId()]).toEqual(['id-1', 'id-2']);
    expect(ctx.day).toBe(1);
    expect(ctx.status).toBe('running');
  });
});
