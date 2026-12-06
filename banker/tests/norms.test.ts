import { beforeEach, describe, expect, test } from 'vitest';
import Decimal from 'decimal.js';
import { BN, D } from '../src/engine/money';
import { openLiability } from '../src/engine/deals';
import { openLoan } from '../src/engine/assets';
import { addFlow, postEntry } from '../src/engine/ledger';
import {
  computeNorms, highLiquidAssets, normImpact, penaltyFor, requiredReserves, snapshot,
} from '../src/engine/norms';
import type { BankState, GameContext, NormKey, NormResult } from '../src/engine/types';
import { makeBank, makeCtx, testConfig } from './helpers';

let ctx: GameContext;
const norm = (bank: BankState, key: NormKey): NormResult => computeNorms(bank, ctx).find((n) => n.key === key)!;
const lend = (bank: BankState, amount: number, term = 60, borrowerId = 'br1', rating: 'A' | 'B' | 'C' | 'D' = 'B') =>
  openLoan(bank, ctx, { borrowerId, loanType: 'corporate', amount: BN(amount), rate: D('0.22'), termDays: term, collateral: 'none', paymentMode: 'at_maturity', rating });
const manualFlow = (bank: BankState, id: string, dueDay: number, direction: 'in' | 'out', amount: number) =>
  addFlow(bank, { id, bankId: bank.id, dealId: null, dueDay, kind: 'principal', direction, amount: BN(amount), status: 'scheduled', memo: 'тест', paidDay: null });

beforeEach(() => {
  ctx = makeCtx({ config: testConfig({ pdPerMonth: { B: '0', A: '0', C: '0', D: '0' } }) });
});

describe('обязательные резервы', () => {
  test('депозиты населения 1000 млрд при деньгах 30 млрд: нужно 40 млрд, нарушение 10 млрд, штраф 0,7 млрд', () => {
    const b = makeBank(ctx, { cash: BN(30) });
    openLiability(b, ctx, { kind: 'deposit_retail', amount: BN(1000), rate: D('0.16'), termDays: 60 });
    lend(b, 1000);
    expect(requiredReserves(b, ctx).eq(BN(40))).toBe(true);
    const r = norm(b, 'reserve');
    expect(r.ok).toBe(false);
    expect(r.shortfall.eq(BN(10))).toBe(true);
    expect(penaltyFor(r, ctx.config).toFixed(2)).toBe('700000000.00');
    expect(r.message).toContain('резерв');
  });

  test('валютные депозиты — 7%, сумовые — 4%', () => {
    const b = makeBank(ctx);
    openLiability(b, ctx, { kind: 'deposit_corp', amount: BN(100), rate: D('0.05'), termDays: 30, fxUsd: D('8000000') });
    openLiability(b, ctx, { kind: 'deposit_retail', amount: BN(100), rate: D('0.16'), termDays: 30 });
    expect(requiredReserves(b, ctx).eq(BN(11))).toBe(true);
  });

  test('достаточные деньги — норматив выполнен, штраф ноль', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    openLiability(b, ctx, { kind: 'deposit_retail', amount: BN(100), rate: D('0.16'), termDays: 30 });
    const r = norm(b, 'reserve');
    expect(r.ok).toBe(true);
    expect(penaltyFor(r, ctx.config).isZero()).toBe(true);
  });
});

describe('достаточность капитала (CAR)', () => {
  test('капитал 100 млрд при активах с весом 1000 млрд → CAR 10%, не хватает 20 млрд, штраф 0,9 млрд', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    openLiability(b, ctx, { kind: 'deposit_corp', amount: BN(900), rate: D('0.16'), termDays: 60 });
    lend(b, 1000);
    const r = norm(b, 'car');
    expect(r.value!.toFixed(4)).toBe('0.1000');
    expect(r.ok).toBe(false);
    expect(r.shortfall.eq(BN(20))).toBe(true);
    expect(penaltyFor(r, ctx.config).toFixed(2)).toBe('900000000.00');
    expect(r.message).toContain('капитал');
  });

  test('вес риска зависит от рейтинга и обеспечения', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    lend(b, 100, 60, 'a', 'A'); // вес 0,75 → 75
    expect(norm(b, 'car').value!.toFixed(4)).toBe(D(100).div(75).toFixed(4));
  });
});

describe('ликвидность (LCR)', () => {
  test('поступления учитываются наполовину, но не более 75% оттоков', () => {
    const b = makeBank(ctx, { cash: BN(10) });
    manualFlow(b, 'o1', 5, 'out', 20);
    manualFlow(b, 'i1', 6, 'in', 8);
    let r = norm(b, 'lcr');
    expect(r.value!.toFixed(4)).toBe('0.6250'); // 10 / (20 − min(4, 15))
    expect(r.shortfall.eq(BN(6))).toBe(true);
    manualFlow(b, 'i2', 7, 'in', 92); // поступления 100 → засчитывается min(50, 15) = 15
    r = norm(b, 'lcr');
    expect(r.value!.toFixed(4)).toBe('2.0000'); // 10 / (20 − 15)... = 2
    expect(r.ok).toBe(true);
  });

  test('текущие счета «убегают» на 10%', () => {
    const b = makeBank(ctx, { cash: BN(5) });
    openLiability(b, ctx, { kind: 'current_account', amount: BN(100), rate: D('0.03'), termDays: null });
    // деньги 105, отток 10 млрд (10% от 100) + проценты 25-го дня попадают в горизонт 30 дней
    const r = norm(b, 'lcr');
    expect(r.value).not.toBeNull();
    expect(r.value!.gt(5)).toBe(true);
  });

  test('горизонт 30 дней: платёж на 31-й день не учитывается', () => {
    const b = makeBank(ctx, { cash: BN(10) });
    manualFlow(b, 'o1', 31, 'out', 20);
    expect(norm(b, 'lcr').value).toBeNull();
  });
});

describe('устойчивое фондирование (NSFR) и доля ликвидных активов', () => {
  test('NSFR = доступное устойчивое фондирование / необходимое', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    openLiability(b, ctx, { kind: 'deposit_corp', amount: BN(100), rate: D('0.16'), termDays: 60 });
    lend(b, 150, 60);
    const r = norm(b, 'nsfr');
    // ASF = 100×1 + 100×0,6 = 160; RSF = 150×0,85 = 127,5
    expect(r.value!.toFixed(4)).toBe('1.2549');
    expect(r.ok).toBe(true);
  });

  test('высоколиквидные активы: 5% при минимуме 10% — не хватает 5 млрд', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    lend(b, 95);
    const r = norm(b, 'hqla');
    expect(r.value!.toFixed(4)).toBe('0.0500');
    expect(r.shortfall.eq(BN(5))).toBe(true);
  });

  test('облигации входят в высоколиквидные активы, заложенные — нет', () => {
    const b = makeBank(ctx, { cash: BN(10), bondsFace: BN(90), bondsTermDays: 60 });
    const lot = b.deals.find((d) => d.kind === 'bond_holding')!;
    const full = highLiquidAssets(b, ctx);
    expect(full.eq(BN(10).plus(lot.carrying))).toBe(true);
    lot.meta.encumbered = BN(60);
    const part = highLiquidAssets(b, ctx);
    expect(part.toFixed(2)).toBe(BN(10).plus(lot.carrying.times(30).div(90)).toFixed(2));
  });
});

describe('крупный риск', () => {
  test('30 млрд одному заёмщику при капитале 100 млрд → 30%, превышение 5 млрд', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    lend(b, 30);
    const r = norm(b, 'large_exposure');
    expect(r.value!.toFixed(4)).toBe('0.3000');
    expect(r.shortfall.eq(BN(5))).toBe(true);
    expect(r.ok).toBe(false);
  });

  test('кредиты разным заёмщикам считаются отдельно', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    lend(b, 20, 60, 'x');
    lend(b, 20, 60, 'y');
    expect(norm(b, 'large_exposure').ok).toBe(true);
  });
});

describe('пустой банк и режимы', () => {
  test('Review 3: пустой банк — без NaN и исключений, все нормативы выполнены', () => {
    const b = makeBank(ctx);
    const all = computeNorms(b, ctx);
    expect(all).toHaveLength(6);
    for (const r of all) {
      expect(r.ok, r.key).toBe(true);
      expect(r.value === null || (Decimal.isDecimal(r.value) && !r.value.isNaN()), r.key).toBe(true);
      expect(r.shortfall.isZero(), r.key).toBe(true);
    }
  });

  test('режим forbid берётся из настроек', () => {
    const c = makeCtx({ config: testConfig({ norms: { car: { mode: 'forbid' } } }) });
    const b = makeBank(c);
    expect(computeNorms(b, c).find((n) => n.key === 'car')!.mode).toBe('forbid');
    expect(computeNorms(b, c).find((n) => n.key === 'lcr')!.mode).toBe('allow');
  });

  test('отрицательный капитал не приводит к NaN, нарушения видны', () => {
    const b = makeBank(ctx, { cash: BN(10) });
    lend(b, 10);
    postEntry(b, { day: 1, kind: 'loss', memo: 'убыток', lines: [{ account: 'EXP_FINES', amount: BN(20) }, { account: 'CASH', amount: BN(-20) }] }, ctx);
    const all = computeNorms(b, ctx);
    for (const r of all) expect(r.value === null || !r.value.isNaN(), r.key).toBe(true);
    const car = all.find((r) => r.key === 'car')!;
    expect(car.ok).toBe(false);
    expect(car.shortfall.toFixed(2)).toBe('11200000000.00'); // 12% × 10 млрд + 10 млрд убытка
    const large = all.find((r) => r.key === 'large_exposure')!;
    expect(large.ok).toBe(false);
    expect(large.shortfall.eq(BN(10))).toBe(true);
  });
});

describe('влияние операции и снимок', () => {
  test('normImpact отличает новое нарушение от уже существовавшего', () => {
    const mk = (key: NormKey, ok: boolean, value: string): NormResult => ({
      key, label: key, value: D(value), limit: D(1), direction: 'min', ok, shortfall: ok ? D(0) : BN(3), mode: 'allow', message: '',
    });
    const before = [mk('lcr', true, '1.2'), mk('car', false, '0.1')];
    const after = [mk('lcr', false, '0.92'), mk('car', false, '0.09')];
    const imp = normImpact(before, after, ctx.config);
    const lcr = imp.find((i) => i.key === 'lcr')!;
    const car = imp.find((i) => i.key === 'car')!;
    expect(lcr.newViolation).toBe(true);
    expect(lcr.violated).toBe(true);
    expect(lcr.finePerDay.toFixed(2)).toBe('560000000.00'); // 0,5 млрд + 2% × 3 млрд
    expect(car.newViolation).toBe(false);
    expect(car.violated).toBe(true);
  });

  test('снимок: свободные деньги = деньги − обязательные резервы', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    openLiability(b, ctx, { kind: 'deposit_retail', amount: BN(100), rate: D('0.16'), termDays: 30 });
    const s = snapshot(b, ctx);
    expect(s.cash.eq(BN(200))).toBe(true);
    expect(s.reserveRequired.eq(BN(4))).toBe(true);
    expect(s.freeCash.eq(BN(196))).toBe(true);
    expect(s.norms).toHaveLength(6);
  });
});
