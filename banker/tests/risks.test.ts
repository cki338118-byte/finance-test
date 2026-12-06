import { beforeEach, describe, expect, test } from 'vitest';
import { BN, D, round2 } from '../src/engine/money';
import { bondPrice, govYield, openLoan } from '../src/engine/assets';
import { openLiability } from '../src/engine/deals';
import { addFlow } from '../src/engine/ledger';
import { assessRisks } from '../src/engine/risks';
import type { BankState, Borrower, GameContext, Rating } from '../src/engine/types';
import { makeBank, makeCtx, testConfig } from './helpers';

const mk = (id: string, rating: Rating = 'B', name = `Заёмщик ${id}`): Borrower =>
  ({ id, name, sector: 'торговля', rating, demandLimit: BN(1000), collaterals: ['none', 'cash'], loanTypes: ['corporate'], maxRateBase: D('0.40') });

let ctx: GameContext;
const by = (risks: ReturnType<typeof assessRisks>, key: string) => risks.find((r) => r.key === key)!;
const lend = (bank: BankState, id: string, amount: number, rating: Rating = 'B', collateral = 'none') =>
  openLoan(bank, ctx, { borrowerId: id, loanType: 'corporate', amount: BN(amount), rate: D('0.22'), termDays: 30, collateral, paymentMode: 'at_maturity', rating });

beforeEach(() => {
  ctx = makeCtx({ borrowers: 'abcdefghijklmnop'.split('').map((i) => mk(i)), config: testConfig() });
});

describe('пять рисков', () => {
  test('всегда ровно пять, в понятном порядке, у каждого есть причина и способы решения', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    const r = assessRisks(b, ctx);
    expect(r.map((x) => x.key)).toEqual(['liquidity', 'credit', 'interest', 'fx', 'concentration']);
    for (const x of r) {
      expect(x.title.length).toBeGreaterThan(0);
      expect(x.cause.length).toBeGreaterThan(0);
      expect(x.solutions.length).toBeGreaterThan(0);
      for (const s of x.solutions) expect(s.label.length + s.action.length).toBeGreaterThan(0);
    }
  });

  test('пустой банк без кредитов и облигаций: все риски низкие, ущерб нулевой, без NaN', () => {
    const r = assessRisks(makeBank(ctx), ctx);
    for (const x of r) {
      expect(x.level).toBe('low');
      expect(x.damage.isZero()).toBe(true);
      expect(x.damagePctOfCapital === null || !x.damagePctOfCapital.isNaN()).toBe(true);
    }
  });
});

describe('концентрация', () => {
  test('пример ТЗ: 35% кредитов у трёх заёмщиков (12 + 12 + 11 из 100 млрд) → высокий риск и «35%» в причине', () => {
    const b = makeBank(ctx, { cash: BN(300) });
    lend(b, 'a', 12); lend(b, 'b', 12); lend(b, 'c', 11);
    for (const id of ['d', 'e', 'f', 'g', 'h', 'i']) lend(b, id, 10);
    lend(b, 'j', 5);
    const risk = by(assessRisks(b, ctx), 'concentration');
    expect(risk.level).toBe('high');
    expect(risk.cause).toContain('35%');
    expect(risk.damage.gt(0)).toBe(true);
    expect(risk.solutions.length).toBeGreaterThan(0);
  });

  test('кредиты поровну всем 16 заёмщикам каталога (тройка = 18,75%) — низкий риск', () => {
    const b = makeBank(ctx, { cash: BN(500) });
    for (const x of ctx.borrowers) lend(b, x.id, 10);
    const risk = by(assessRisks(b, ctx), 'concentration');
    expect(risk.level).toBe('low');
  });

  test('средний уровень: тройка крупнейших — от 20% до 30%', () => {
    const b = makeBank(ctx, { cash: BN(500) });
    lend(b, 'a', 10); lend(b, 'b', 10); lend(b, 'c', 10); // 30 из 125 = 24%
    for (const id of ['d', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm']) lend(b, id, 9.5);
    const risk = by(assessRisks(b, ctx), 'concentration');
    expect(risk.level).toBe('medium');
  });
});

describe('ликвидность', () => {
  test('разрыв в календаре → высокий риск; ущерб = нехватка × (штраф 1% + проценты 30% за 7 дней)', () => {
    const b = makeBank(ctx, { cash: BN(10) });
    addFlow(b, { id: 'o1', bankId: b.id, dealId: null, dueDay: 12, kind: 'principal', direction: 'out', amount: BN(30), status: 'scheduled', memo: 'тест', paidDay: null });
    const r = by(assessRisks(b, ctx), 'liquidity');
    expect(r.level).toBe('high');
    const expected = round2(BN(20).times(D('0.01').plus(D('0.30').times(7).div(365))));
    expect(r.damage.eq(expected)).toBe(true);
    expect(r.cause).toContain('12-го числа');
    expect(r.solutions.map((s) => s.action)).toEqual(expect.arrayContaining(['market', 'repo']));
  });

  test('деньги есть — низкий риск', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    expect(by(assessRisks(b, ctx), 'liquidity').level).toBe('low');
  });
});

describe('кредитный риск', () => {
  test('слабый заёмщик без залога: ущерб = потеря по LGD минус созданный резерв, заёмщик назван в причине', () => {
    ctx.borrowers.push(mk('z', 'D', 'Рискстрой'));
    const b = makeBank(ctx, { cash: BN(100) });
    const loan = lend(b, 'z', 50, 'D', 'none');
    const r = by(assessRisks(b, ctx), 'credit');
    const provision = loan.meta.provision as typeof loan.principal;
    expect(r.damage.eq(BN(50).times('0.6').minus(provision))).toBe(true);
    expect(r.level).toBe('high'); // потеря превышает 10% капитала
    expect(r.cause).toContain('Рискстрой');
    expect(r.damagePctOfCapital!.gt(0)).toBe(true);
  });

  test('надёжный заёмщик с залогом деньгами — низкий риск', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    lend(b, 'a', 10, 'A', 'cash');
    expect(by(assessRisks(b, ctx), 'credit').level).toBe('low');
  });
});

describe('процентный и валютный риск', () => {
  test('процентный: облигации дешевеют при росте ставок на 2 п.п., ущерб растёт с долей облигаций', () => {
    const small = makeBank(ctx, { id: 'b1', cash: BN(100), bondsFace: BN(10), bondsTermDays: 60 });
    const big = makeBank(ctx, { id: 'b2', cash: BN(100), bondsFace: BN(90), bondsTermDays: 60 });
    const lot = big.deals.find((d) => d.kind === 'bond_holding')!;
    const rem = 60 - 1;
    const expected = lot.carrying.minus(bondPrice(lot.principal, govYield(ctx, rem).plus('0.02'), rem));
    const rBig = by(assessRisks(big, ctx), 'interest');
    expect(rBig.damage.eq(expected)).toBe(true);
    expect(rBig.damage.gt(by(assessRisks(small, ctx), 'interest').damage)).toBe(true);
  });

  test('валютный: открытая позиция 12 млрд × шок 10% = 1,2 млрд; при малом капитале — высокий риск', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    openLiability(b, ctx, { kind: 'deposit_retail', amount: BN(12), rate: D('0.05'), termDays: 30, fxUsd: D('1000000') });
    const r = by(assessRisks(b, ctx), 'fx');
    expect(r.damage.toFixed(2)).toBe('1200000000.00');
    expect(r.level).toBe('low'); // 1,2 из 100 млрд капитала
    const small = makeBank(ctx, { id: 'b2', cash: BN(10) });
    openLiability(small, ctx, { kind: 'deposit_retail', amount: BN(12), rate: D('0.05'), termDays: 30, fxUsd: D('1000000') });
    expect(by(assessRisks(small, ctx), 'fx').level).toBe('high');
  });
});
