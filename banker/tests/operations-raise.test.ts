import { beforeEach, describe, expect, test } from 'vitest';
import { BN, D } from '../src/engine/money';
import { interestForDays } from '../src/engine/interest';
import { accrueDeal } from '../src/engine/deals';
import { balanceOf } from '../src/engine/ledger';
import { addFlow } from '../src/engine/ledger';
import { freeBondFace } from '../src/engine/assets';
import { computeNorms } from '../src/engine/norms';
import { fundingQuote } from '../src/engine/pricing';
import { applyOperation, previewOperation, validateOperation } from '../src/engine/operations';
import { reconcile } from '../src/engine/reconcile';
import type { BankState, GameContext, OperationInput } from '../src/engine/types';
import { expectBalanced, makeBank, makeCtx, testConfig } from './helpers';

let ctx: GameContext;
let bank: BankState;
const raise = (amount: Decimalish, termDays = 30, instrument: 'deposit_corp' | 'deposit_retail' | 'current_account' | 'bond_issue' = 'deposit_corp', fx = false): OperationInput =>
  ({ type: 'raise', instrument, amount: amount as never, termDays: instrument === 'current_account' ? undefined : termDays, fx });
type Decimalish = ReturnType<typeof BN>;

beforeEach(() => {
  ctx = makeCtx({ config: testConfig({ rates: { depositCorp: [{ upToDays: 9999, rate: '0.18' }] } }) });
  bank = makeBank(ctx, { cash: BN(20) });
});

describe('цены привлечения', () => {
  test('ставка по корзине срока, сдвиг рынка, валюта и надбавка за нарушения', () => {
    const c = makeCtx({ config: testConfig({ rates: { depositRetail: [{ upToDays: 30, rate: '0.14' }, { upToDays: 9999, rate: '0.16' }], violationPremium: '0.005' } }) });
    const b = makeBank(c, { cash: BN(20) });
    expect(fundingQuote(b, c, 'deposit_retail', 20, false).rate.eq('0.14')).toBe(true);
    expect(fundingQuote(b, c, 'deposit_retail', 45, false).rate.eq('0.16')).toBe(true);
    expect(fundingQuote(b, c, 'deposit_retail', 20, true).rate.eq(c.config.rates.fxDeposit)).toBe(true);
    c.market.baseShift = D('0.02');
    expect(fundingQuote(b, c, 'deposit_retail', 20, false).rate.eq('0.16')).toBe(true);
  });

  test('за каждый нарушенный норматив вкладчики требуют надбавку', () => {
    const c = makeCtx({ config: testConfig({ pdPerMonth: { B: '0' }, rates: { violationPremium: '0.005' } }) });
    const b = makeBank(c, { cash: BN(30) });
    applyOperation(b, c, { type: 'raise', instrument: 'deposit_retail', amount: BN(1000), termDays: 60 });
    const violated = computeNorms(b, c).filter((n) => !n.ok).length;
    const base = c.config.rates.depositRetail[0].rate;
    const q = fundingQuote(b, c, 'deposit_retail', 30, false);
    expect(q.rate.eq(base.plus(D('0.005').times(violated)))).toBe(true);
  });

  test('остаток дневного лимита уменьшается по уже привлечённому сегодня', () => {
    expect(fundingQuote(bank, ctx, 'deposit_corp', 30, false).limitLeftToday!.eq(BN(300))).toBe(true);
    applyOperation(bank, ctx, raise(BN(200)));
    expect(fundingQuote(bank, ctx, 'deposit_corp', 30, false).limitLeftToday!.eq(BN(100))).toBe(true);
  });
});

describe('привлечение: предпросмотр', () => {
  test('пример ТЗ: 200 млрд на 30 дней под 18% — простые слова и ничего не меняется', () => {
    const entries = bank.entries.length;
    const p = previewOperation(bank, ctx, raise(BN(200), 30));
    expect(p.ok).toBe(true);
    expect(p.headline).toContain('Вы привлечёте 200 млрд сумов на 30 дней под 18% годовых.');
    expect(p.headline).toContain('Проценты составят 2,959 млрд сумов.');
    expect(p.headline).toContain('Возврат основной суммы — 30-го числа.');
    expect(p.terms.totalInterest.toFixed(2)).toBe('2958904109.59');
    expect(p.terms.maturityDay).toBe(30);
    expect(p.terms.principalDay).toBe(30);
    expect(bank.entries.length).toBe(entries);
    expect(bank.deals).toHaveLength(0);
    expect(bank.pending.dealsNew).toHaveLength(0);
  });

  test('до/после: деньги +200 млрд, обязательные резервы +8 млрд (4%)', () => {
    const p = previewOperation(bank, ctx, raise(BN(200), 30));
    expect(p.after.cash.minus(p.before.cash).eq(BN(200))).toBe(true);
    expect(p.after.reserveRequired.minus(p.before.reserveRequired).eq(BN(8))).toBe(true);
  });

  test('график платежей в предпросмотре: основной долг и проценты со всеми датами', () => {
    const p = previewOperation(bank, ctx, raise(BN(100), 30));
    expect(p.flows.map((f) => [f.day, f.direction, f.amount.toFixed(2)])).toEqual([
      [25, 'out', '1232876712.33'], [30, 'out', '100000000000.00'], [55, 'out', '246575342.46'],
    ]);
    expect(p.terms.interestDays).toEqual([25, 55]);
  });

  test('влияние на прибыль: стоимость привлечения за текущий месяц и до срока', () => {
    const p = previewOperation(bank, ctx, raise(BN(100), 30));
    expect(p.profit.untilMaturity.eq(interestForDays(BN(100), D('0.18'), 30).neg())).toBe(true);
    expect(p.profit.thisMonth.eq(interestForDays(BN(100), D('0.18'), 30).neg())).toBe(true);
  });

  test('одинаковые условия дают одинаковый хэш', () => {
    expect(previewOperation(bank, ctx, raise(BN(100))).termsHash).toBe(previewOperation(bank, ctx, raise(BN(100))).termsHash);
    expect(previewOperation(bank, ctx, raise(BN(100))).termsHash).not.toBe(previewOperation(bank, ctx, raise(BN(101))).termsHash);
  });

  test('текущие счета без срока: проценты за месяц', () => {
    const p = previewOperation(bank, ctx, raise(BN(50), 0, 'current_account'));
    expect(p.ok).toBe(true);
    expect(p.terms.maturityDay).toBeNull();
    expect(p.headline).toContain('Проценты за месяц составят');
  });
});

describe('привлечение: проведение', () => {
  test('применение пишет проводки, сделку и платежи; баланс сходится', () => {
    const p = previewOperation(bank, ctx, raise(BN(100), 21, 'deposit_corp'));
    const r = applyOperation(bank, ctx, raise(BN(100), 21, 'deposit_corp'), { expectedHash: p.termsHash });
    expect(r.ok).toBe(true);
    expect(bank.deals).toHaveLength(1);
    expect(bank.flows.map((f) => [f.kind, f.dueDay])).toEqual(expect.arrayContaining([['principal', 21], ['interest', 25]]));
    expect(balanceOf(bank, 'CASH').eq(BN(120))).toBe(true);
    expect(bank.pending.entries.length).toBeGreaterThan(0);
    expectBalanced(bank);
  });

  test('валютный депозит хранит доллары и требует резерв 7%', () => {
    const r = applyOperation(bank, ctx, raise(BN(12), 30, 'deposit_retail', true));
    expect(r.ok).toBe(true);
    const d = bank.deals[0];
    expect(d.fxUsd!.toFixed(2)).toBe('1000000.00');
    expect(d.rate.eq(ctx.config.rates.fxDeposit)).toBe(true);
    expect(previewOperation(bank, ctx, raise(BN(1), 30)).before.reserveRequired.eq(BN(12).times('0.07'))).toBe(true);
  });
});

describe('Review Focus: некорректный ввод', () => {
  test('Review 1: ноль, минус и доли тийина → blockers, а не исключение', () => {
    for (const amount of [D(0), D(-1), D('1.005')]) {
      const p = previewOperation(bank, ctx, raise(amount as never));
      expect(p.ok).toBe(false);
      expect(p.blockers[0].code).toBe('bad_amount');
    }
  });

  test('абсурдно большая сумма → bad_amount, а не исключение (иначе в базе переполнение числа)', () => {
    for (const type of ['raise', 'repo', 'capital'] as const) {
      const huge = D('1e30');
      const input: OperationInput = type === 'raise' ? raise(huge as never) : type === 'repo' ? { type, amount: huge, termDays: 5 } : { type, amount: huge };
      expect(validateOperation(bank, ctx, input)[0].code, type).toBe('bad_amount');
    }
  });

  test('срок вне границ или не целый → bad_term', () => {
    for (const t of [6, 61, 0, 7.5]) expect(validateOperation(bank, ctx, raise(BN(10), t))[0].code).toBe('bad_term');
    expect(validateOperation(bank, ctx, { type: 'raise', instrument: 'deposit_corp', amount: BN(10) })[0].code).toBe('bad_term');
  });

  test('Review 2: игра не идёт или лицензия отозвана → понятная блокировка', () => {
    for (const status of ['draft', 'paused', 'finished'] as const) {
      const r = applyOperation(bank, { ...ctx, status }, raise(BN(10)));
      expect(r).toMatchObject({ ok: false, blockers: [{ code: 'game_not_running' }] });
    }
    bank.status = 'revoked';
    expect(validateOperation(bank, ctx, raise(BN(10)))[0].code).toBe('bank_revoked');
    expect(bank.entries.length).toBe(1);
  });

  test('дневной лимит: больше лимита нельзя', () => {
    expect(validateOperation(bank, ctx, raise(BN(400)))[0].code).toBe('daily_limit');
    applyOperation(bank, ctx, raise(BN(200)));
    expect(validateOperation(bank, ctx, raise(BN(150)))[0].code).toBe('daily_limit');
    expect(validateOperation(bank, ctx, raise(BN(100))).length).toBe(0);
  });

  test('Review 4: условия изменились между просмотром и подтверждением → terms_changed, банк не изменён', () => {
    const input = raise(BN(100));
    const p = previewOperation(bank, ctx, input);
    ctx.market.baseShift = D('0.01');
    const entries = bank.entries.length;
    const r = applyOperation(bank, ctx, input, { expectedHash: p.termsHash });
    expect(r).toMatchObject({ ok: false, blockers: [{ code: 'terms_changed' }] });
    expect(bank.entries.length).toBe(entries);
    expect(bank.deals).toHaveLength(0);
  });

  test('неподдержанный тип операции → blocker, а не исключение', () => {
    expect(validateOperation(bank, ctx, { type: 'nope' } as never)[0].code).toBe('unsupported_operation');
  });
});

describe('РЕПО', () => {
  let b: BankState;
  beforeEach(() => {
    b = makeBank(ctx, { cash: BN(20), bondsFace: BN(90), bondsTermDays: 60 });
  });

  test('под залог облигаций: нужен залог amount/(1 − 5%), заложенное не считается свободным', () => {
    const free0 = freeBondFace(b);
    const r = applyOperation(b, ctx, { type: 'repo', amount: BN(80), termDays: 6 });
    expect(r.ok).toBe(true);
    const repo = b.deals.find((d) => d.kind === 'repo')!;
    expect(repo.interestMode).toBe('at_maturity');
    const col = repo.meta.collateral as { lotId: string; face: { toFixed(n: number): string } }[];
    expect(col).toHaveLength(1);
    expect(freeBondFace(b).lt(free0)).toBe(true);
    const lot = b.deals.find((d) => d.kind === 'bond_holding')!;
    const collateralValue = lot.carrying.times((lot.meta.encumbered as typeof lot.principal)).div(lot.principal);
    expect(collateralValue.gte(BN(80).div('0.95').minus(1))).toBe(true);
    expectBalanced(b);
  });

  test('не хватает облигаций → no_collateral', () => {
    const p = previewOperation(b, ctx, { type: 'repo', amount: BN(100), termDays: 6 });
    expect(p.ok).toBe(false);
    expect(p.blockers[0].code).toBe('no_collateral');
  });

  test('при возврате РЕПО залог снова свободен (через платёж основной суммы)', () => {
    applyOperation(b, ctx, { type: 'repo', amount: BN(80), termDays: 6 });
    const repo = b.deals.find((d) => d.kind === 'repo')!;
    for (let day = 1; day <= 6; day++) accrueDeal(b, ctx, repo, day);
    expect(repo.accrued.toFixed(2)).toBe(interestForDays(BN(80), ctx.config.rates.repo, 6).toFixed(2));
  });

  test('предупреждение о новом нарушении ликвидности и «внеплановой проверке»', () => {
    addFlow(b, { id: 'o1', bankId: b.id, dealId: null, dueDay: 10, kind: 'principal', direction: 'out', amount: BN(90), status: 'scheduled', memo: 'тест', paidDay: null });
    const p = previewOperation(b, ctx, { type: 'repo', amount: BN(80), termDays: 6 });
    const w = p.warnings.find((x) => x.code === 'norm_lcr');
    expect(w).toBeDefined();
    expect(w!.message).toContain('Возможный штраф');
    expect(w!.message).toContain('внеплановой проверки');
    expect(p.normImpact.find((n) => n.key === 'lcr')!.newViolation).toBe(true);
  });

  test('норматив в режиме «запрещено» блокирует операцию', () => {
    const c = makeCtx({ config: testConfig({ norms: { lcr: { mode: 'forbid' } } }) });
    const bb = makeBank(c, { cash: BN(20), bondsFace: BN(90), bondsTermDays: 60 });
    addFlow(bb, { id: 'o1', bankId: bb.id, dealId: null, dueDay: 10, kind: 'principal', direction: 'out', amount: BN(90), status: 'scheduled', memo: 'тест', paidDay: null });
    const r = applyOperation(bb, c, { type: 'repo', amount: BN(80), termDays: 6 });
    expect(r).toMatchObject({ ok: false, blockers: [{ code: 'norm_forbidden' }] });
    expect(bb.deals.filter((d) => d.kind === 'repo')).toHaveLength(0);
  });
});

describe('капитал акционеров', () => {
  test('увеличивает уставный капитал, не создаёт сделок и не является прибылью', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    const r = applyOperation(b, ctx, { type: 'capital', amount: BN(10) });
    expect(r.ok).toBe(true);
    expect(balanceOf(b, 'CAPITAL_PAID').eq(BN(110))).toBe(true);
    expect(b.capitalInjected.eq(BN(10))).toBe(true);
    expect(b.deals).toHaveLength(0);
    expect(b.pending.bankTouched).toBe(true);
    expect(balanceOf(b, 'CASH').eq(BN(110))).toBe(true);
    expectBalanced(b);
  });

  test('сверх лимита (20% стартового капитала) → capital_limit', () => {
    const b = makeBank(ctx, { cash: BN(100) });
    expect(applyOperation(b, ctx, { type: 'capital', amount: BN(20) }).ok).toBe(true);
    expect(validateOperation(b, ctx, { type: 'capital', amount: BN(1) })[0].code).toBe('capital_limit');
  });
});

describe('продление депозита', () => {
  const setup = () => {
    const r = applyOperation(bank, ctx, { type: 'raise', instrument: 'deposit_corp', amount: BN(100), termDays: 21 });
    expect(r.ok).toBe(true);
    return bank.deals.find((d) => d.kind === 'deposit_corp')!;
  };

  test('часть депозита продлевается на 5 дней: ставка продления = старая + надбавка, остальное возвращается в срок', () => {
    const d = setup();
    const r = applyOperation(bank, ctx, { type: 'extend_deposit', dealId: d.id, extraDays: 5, amount: BN(50) });
    expect(r.ok).toBe(true);
    const parts = bank.deals.filter((x) => x.kind === 'deposit_corp');
    expect(parts).toHaveLength(2);
    const stay = parts.find((x) => x.maturityDay === 21)!;
    const ext = parts.find((x) => x.maturityDay === 26)!;
    expect(stay.principal.eq(BN(50))).toBe(true);
    expect(ext.principal.eq(BN(50))).toBe(true);
    const flows = (id: string) => bank.flows.filter((f) => f.dealId === id && f.status === 'scheduled').map((f) => [f.kind, f.dueDay]);
    expect(flows(ext.id)).toEqual(expect.arrayContaining([['principal', 26]]));
    // договорённость о продлении: проценты по продлённой части платятся вместе с её возвратом (26-го), а не 25-го
    expect(flows(ext.id).filter((f) => f[0] === 'interest')).toEqual([['interest', 26]]);
    expect(flows(stay.id).filter((f) => f[0] === 'interest')).toEqual([['interest', 25]]);
    expect(flows(stay.id)).toEqual(expect.arrayContaining([['principal', 21]]));
    expect(balanceOf(bank, 'DEPOSITS_CORP').eq(BN(100))).toBe(true); // новых денег нет
    expect(balanceOf(bank, 'CASH').eq(BN(120))).toBe(true);
    // ставка депозита в этом тесте 18%; проценты продлённой части: 21 день по 18% и 5 дней по 19,5% (18% + 1,5 п.п.)
    expect(ext.rate.eq('0.18')).toBe(true);
    for (let day = 1; day <= 26; day++) accrueDeal(bank, ctx, ext, day);
    const expected = interestForDays(BN(50), D('0.18'), 21).plus(interestForDays(BN(50), D('0.195'), 5));
    expect(ext.accrued.toFixed(2)).toBe(expected.toFixed(2));
    expect(ext.accrued.toFixed(2)).toBe('651369863.02');
    for (let day = 1; day <= 21; day++) accrueDeal(bank, ctx, stay, day);
    expect(stay.accrued.toFixed(2)).toBe(interestForDays(BN(50), D('0.18'), 21).toFixed(2));
    expectBalanced(bank);
  });

  test('весь депозит целиком: срок сдвигается, новая сделка не создаётся', () => {
    const d = setup();
    applyOperation(bank, ctx, { type: 'extend_deposit', dealId: d.id, extraDays: 5, amount: BN(100) });
    expect(bank.deals.filter((x) => x.kind === 'deposit_corp')).toHaveLength(1);
    expect(d.maturityDay).toBe(26);
    expect(bank.flows.filter((f) => f.dealId === d.id && f.status === 'scheduled' && f.kind === 'principal').map((f) => f.dueDay)).toEqual([26]);
    expectBalanced(bank);
  });

  test('предпросмотр продления показывает стоимость продления и ничего не меняет', () => {
    const d = setup();
    const p = previewOperation(bank, ctx, { type: 'extend_deposit', dealId: d.id, extraDays: 5, amount: BN(50) });
    expect(p.ok).toBe(true);
    expect(p.terms.rate!.eq('0.195')).toBe(true); // 18% по депозиту + 1,5 п.п. за продление
    expect(p.terms.totalInterest.eq(interestForDays(BN(50), D('0.195'), 5))).toBe(true);
    expect(bank.deals.filter((x) => x.kind === 'deposit_corp')).toHaveLength(1);
    expect(p.after.cash.eq(p.before.cash)).toBe(true);
  });

  test('нельзя продлить: не депозит, чужая сумма больше остатка, срок вышел', () => {
    const d = setup();
    expect(validateOperation(bank, ctx, { type: 'extend_deposit', dealId: d.id, extraDays: 5, amount: BN(200) })[0].code).toBe('bad_amount');
    expect(validateOperation(bank, ctx, { type: 'extend_deposit', dealId: 'нет', extraDays: 5, amount: BN(10) })[0].code).toBe('not_extendable');
    expect(validateOperation(bank, ctx, { type: 'extend_deposit', dealId: d.id, extraDays: 0, amount: BN(10) })[0].code).toBe('bad_term');
    ctx.day = 22;
    expect(validateOperation(bank, ctx, { type: 'extend_deposit', dealId: d.id, extraDays: 5, amount: BN(10) })[0].code).toBe('not_extendable');
  });

  test('сверка после продления: подучёт сходится с проводками', () => {
    const d = setup();
    applyOperation(bank, ctx, { type: 'extend_deposit', dealId: d.id, extraDays: 5, amount: BN(37) });
    expect(reconcile(bank).ok).toBe(true);
  });
});
