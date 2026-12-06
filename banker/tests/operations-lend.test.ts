import { beforeEach, describe, expect, test } from 'vitest';
import { BN, D, round2 } from '../src/engine/money';
import { interestForDays } from '../src/engine/interest';
import { bondPrice, govYield } from '../src/engine/assets';
import { openLiability } from '../src/engine/deals';
import { balanceOf } from '../src/engine/ledger';
import { applyOperation, previewOperation, validateOperation } from '../src/engine/operations';
import { formatSum } from '../src/lib/format';
import type { BankState, Borrower, GameContext, OperationInput } from '../src/engine/types';
import { expectBalanced, makeBank, makeCtx, testConfig } from './helpers';

const borrowers: Borrower[] = [
  { id: 'br1', name: 'Агро-Юг', sector: 'сельское хозяйство', rating: 'B', demandLimit: BN(150), collaterals: ['none', 'real_estate', 'cash'], loanTypes: ['corporate', 'investment'], maxRateBase: D('0.23') },
  { id: 'brD', name: 'Рискстрой', sector: 'строительство', rating: 'D', demandLimit: BN(50), collaterals: ['none'], loanTypes: ['corporate'], maxRateBase: D('0.40') },
];

let ctx: GameContext;
let bank: BankState;
beforeEach(() => {
  ctx = makeCtx({ borrowers, config: testConfig({ loanTypes: { corporate: { fee: '0.005' } } }) });
  bank = makeBank(ctx, { cash: BN(200) });
  openLiability(bank, ctx, { kind: 'deposit_corp', amount: BN(100), rate: D('0.16'), termDays: 60 }); // стоимость денег банка 16%
});

const loan = (over: Partial<Extract<OperationInput, { type: 'loan' }>> = {}): OperationInput => ({
  type: 'loan', loanType: 'corporate', borrowerId: 'br1', amount: BN(100), rate: D('0.22'), termDays: 30, collateral: 'none', paymentMode: 'at_maturity', ...over,
});

describe('кредит: расчёт для игрока', () => {
  test('чистая ожидаемая прибыль = проценты + комиссия − ожидаемые потери (независимый расчёт)', () => {
    const p = previewOperation(bank, ctx, loan());
    expect(p.ok).toBe(true);
    const income = interestForDays(BN(100), D('0.22'), 30);            // 1 808 219 178,08
    const fee = round2(BN(100).times('0.005'));                        // 0,5 млрд
    const el = round2(BN(100).times('0.01').times(30).div(30).times('0.6')); // 0,6 млрд
    const l = p.loan!;
    expect(l.expectedIncome.eq(income)).toBe(true);
    expect(l.fee.eq(fee)).toBe(true);
    expect(l.expectedLoss.eq(el)).toBe(true);
    expect(l.reserve.eq(el)).toBe(true);
    expect(l.netExpected.eq(income.plus(fee).minus(el))).toBe(true);
    const funding = round2(BN(100).times('0.16').times(30).div(365)); // 1 315 068 493,15
    expect(l.fundingCost.eq(funding)).toBe(true);
    expect(l.netAfterFunding.eq(l.netExpected.minus(funding))).toBe(true);
    expect(l.maxBorrowerRate.eq('0.23')).toBe(true);
    expect(l.verdict).toBe('good');
  });

  test('простые слова: «принесёт примерно … ожидаемая прибыль составляет …»', () => {
    const p = previewOperation(bank, ctx, loan());
    expect(p.headline).toContain('Этот кредит принесёт банку примерно');
    expect(p.headline).toContain(formatSum(p.loan!.expectedIncome));
    expect(p.headline).toContain('С учётом риска ожидаемая прибыль составляет ' + formatSum(p.loan!.netExpected));
    expect(p.headline).toContain('Возврат — 30-го числа.');
  });

  test('заёмщик D без залога по предельной ставке — ожидаемый убыток, объяснение по-русски', () => {
    const p = previewOperation(bank, ctx, loan({ borrowerId: 'brD', amount: BN(50), rate: D('0.40') }));
    expect(p.ok).toBe(true);
    expect(p.loan!.netExpected.lt(0)).toBe(true);
    expect(p.loan!.verdict).toBe('bad');
    expect(p.loan!.reasons.join(' ')).toContain('убыточ');
    expect(p.warnings.some((w) => w.code === 'loan_bad')).toBe(true);
  });

  test('график платежей показан и совпадает с проведёнными платежами', () => {
    const r = applyOperation(bank, ctx, loan({ paymentMode: 'interest_day', termDays: 26 }));
    expect(r.ok).toBe(true);
    const deal = bank.deals.find((d) => d.kind === 'loan')!;
    const real = bank.flows.filter((f) => f.dealId === deal.id).map((f) => [f.dueDay, f.kind, f.amount.toFixed(2)]).sort();
    const shown = (r as { preview: { loan: { schedule: { day: number; kind: string; amount: { toFixed(n: number): string } }[] } } }).preview.loan.schedule
      .map((s) => [s.day, s.kind, s.amount.toFixed(2)]).sort();
    expect(shown).toEqual(real);
    expectBalanced(bank);
  });

  test('применение: деньги, резерв, комиссия, использование спроса заёмщика', () => {
    applyOperation(bank, ctx, loan());
    expect(balanceOf(bank, 'LOANS').eq(BN(100))).toBe(true);
    expect(balanceOf(bank, 'INC_FEES').eq(BN(0.5))).toBe(true);
    expect(balanceOf(bank, 'LOAN_LOSS_RESERVE').eq(BN(-0.6))).toBe(true);
    expect(ctx.borrowerUsage.br1.eq(BN(100))).toBe(true);
    expectBalanced(bank);
  });

  test('предпросмотр не трогает ни банк, ни спрос заёмщика', () => {
    previewOperation(bank, ctx, loan());
    expect(bank.deals.filter((d) => d.kind === 'loan')).toHaveLength(0);
    expect(ctx.borrowerUsage.br1).toBeUndefined();
  });

  test('одинаковые условия — одинаковый хэш; другая ставка — другой', () => {
    expect(previewOperation(bank, ctx, loan()).termsHash).toBe(previewOperation(bank, ctx, loan()).termsHash);
    expect(previewOperation(bank, ctx, loan()).termsHash).not.toBe(previewOperation(bank, ctx, loan({ rate: D('0.21') })).termsHash);
  });
});

describe('кредит: что запрещено и почему', () => {
  const code = (input: OperationInput) => validateOperation(bank, ctx, input)[0]?.code;

  test('ставка выше, чем готов платить заёмщик → rate_too_high с рыночной ставкой в тексте', () => {
    const b = validateOperation(bank, ctx, loan({ rate: D('0.30') }))[0];
    expect(b.code).toBe('rate_too_high');
    expect(b.message).toContain('23%');
  });

  test('спрос заёмщика общий: после 100 млрд ещё 60 нельзя, 50 можно', () => {
    applyOperation(bank, ctx, loan());
    expect(code(loan({ amount: BN(60) }))).toBe('borrower_demand');
    expect(code(loan({ amount: BN(50) }))).toBeUndefined();
  });

  test('не хватает денег → no_cash', () => {
    const poor = makeBank(ctx, { id: 'b2', cash: BN(10) });
    expect(validateOperation(poor, ctx, loan({ amount: BN(50) }))[0].code).toBe('no_cash');
  });

  test('обеспечение: нельзя то, чего нет у заёмщика; вид кредита не подходит заёмщику; срок больше максимума', () => {
    expect(code(loan({ collateral: 'equipment' }))).toBe('collateral_not_allowed');
    expect(code(loan({ loanType: 'consumer' }))).toBe('loan_type_not_allowed');
    expect(code(loan({ termDays: 61 }))).toBe('bad_term');
    expect(code(loan({ termDays: 0 }))).toBe('bad_term');
  });

  test('некорректные сумма, ставка и заёмщик → blockers без исключений', () => {
    expect(code(loan({ amount: D(0) }))).toBe('bad_amount');
    expect(code(loan({ amount: D('1.005') }))).toBe('bad_amount');
    expect(code(loan({ rate: D(0) }))).toBe('bad_rate');
    expect(code(loan({ rate: D(2) }))).toBe('bad_rate');
    expect(code(loan({ borrowerId: 'нет' }))).toBe('unknown_borrower');
    expect(code(loan({ loanType: 'нет' }))).toBe('bad_loan_type');
  });

  test('игра на паузе → game_not_running', () => {
    expect(validateOperation(bank, { ...ctx, status: 'paused' }, loan())[0].code).toBe('game_not_running');
  });

  test('крупный риск: предупреждение со штрафом; в режиме forbid — запрет', () => {
    const p = previewOperation(bank, ctx, loan());
    const w = p.warnings.find((x) => x.code === 'norm_large_exposure');
    expect(w).toBeDefined();
    expect(w!.message).toContain('Возможный штраф');
    const c = makeCtx({ borrowers, config: testConfig({ loanTypes: { corporate: { fee: '0.005' } }, norms: { largeExposure: { mode: 'forbid' } } }) });
    const b = makeBank(c, { cash: BN(200) });
    openLiability(b, c, { kind: 'deposit_corp', amount: BN(100), rate: D('0.16'), termDays: 60 });
    const r = applyOperation(b, c, loan());
    expect(r).toMatchObject({ ok: false, blockers: [{ code: 'norm_forbidden' }] });
    expect(b.deals.filter((d) => d.kind === 'loan')).toHaveLength(0);
  });
});

describe('облигации', () => {
  test('покупка: цена по доходности, деньги списаны, график — погашение номиналом', () => {
    const op: OperationInput = { type: 'bond_buy', termDays: 60, face: BN(50) };
    const p = previewOperation(bank, ctx, op);
    const price = bondPrice(BN(50), govYield(ctx, 60), 60);
    expect(p.ok).toBe(true);
    expect(p.after.cash.eq(p.before.cash.minus(price))).toBe(true);
    expect(p.terms.totalInterest.eq(BN(50).minus(price))).toBe(true);
    expect(p.flows.map((f) => [f.day, f.direction, f.amount.toFixed(2)])).toEqual([[60, 'in', BN(50).toFixed(2)]]);
    const r = applyOperation(bank, ctx, op, { expectedHash: p.termsHash });
    expect(r.ok).toBe(true);
    expect(balanceOf(bank, 'BONDS').eq(price)).toBe(true);
    expectBalanced(bank);
  });

  test('покупка на слишком большую сумму → no_cash; плохой срок → bad_term', () => {
    expect(validateOperation(bank, ctx, { type: 'bond_buy', termDays: 60, face: BN(500) })[0].code).toBe('no_cash');
    expect(validateOperation(bank, ctx, { type: 'bond_buy', termDays: 3, face: BN(5) })[0].code).toBe('bad_term');
  });

  test('продажа: деньги = цена × (1 − спред), остаток лота уменьшается; больше свободных нельзя', () => {
    const b = makeBank(ctx, { id: 'b2', cash: BN(20), bondsFace: BN(90), bondsTermDays: 60 });
    const lot = b.deals.find((d) => d.kind === 'bond_holding')!;
    const p = previewOperation(b, ctx, { type: 'bond_sell', lotId: lot.id, face: BN(40) });
    expect(p.ok).toBe(true);
    const market = bondPrice(BN(40), govYield(ctx, 60), 60);
    expect(p.after.cash.minus(p.before.cash).eq(round2(market.times(D(1).minus(ctx.config.rates.bondSellSpread))))).toBe(true);
    applyOperation(b, ctx, { type: 'bond_sell', lotId: lot.id, face: BN(40) });
    expect(lot.principal.eq(BN(50))).toBe(true);
    lot.meta.encumbered = BN(30);
    expect(validateOperation(b, ctx, { type: 'bond_sell', lotId: lot.id, face: BN(30) })[0].code).toBe('no_bonds');
    expect(validateOperation(b, ctx, { type: 'bond_sell', lotId: 'нет', face: BN(1) })[0].code).toBe('no_bonds');
    expectBalanced(b);
  });
});
