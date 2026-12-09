import { describe, expect, test } from 'vitest';
import { applyOperation } from '../src/engine/operations';
import { defaultConfig } from '../src/engine/config';
import { maxBorrowerRate } from '../src/engine/assets';
import { balanceOf } from '../src/engine/ledger';
import type Decimal from 'decimal.js';
import { BN, D } from '../src/engine/money';
import { computeNorms } from '../src/engine/norms';
import { createInitialBank, defaultBorrowers } from '../src/engine/seed';
import { solveAllGaps } from '../src/engine/options';
import type { BankState, GameContext, OperationInput } from '../src/engine/types';
import { BOT_STYLES, cheapestExecutable, planBotDay, type BotStyle } from '../src/server/bot';
import { makeCtx } from './helpers';

const STYLES = Object.keys(BOT_STYLES) as BotStyle[];

function fresh(over: Partial<GameContext> = {}): { bank: BankState; ctx: GameContext } {
  const ctx = makeCtx({ config: defaultConfig(), borrowers: defaultBorrowers(), ...over });
  return { bank: createInitialBank(ctx, { id: 'bot', name: 'Бот', variant: 0 }), ctx };
}

/** Банк, у которого много свободных денег (привлечён крупный депозит): боту есть что выдавать. */
function rich(style: BotStyle = 'balanced'): { bank: BankState; ctx: GameContext; style: BotStyle } {
  const { bank, ctx } = fresh();
  const r = applyOperation(bank, ctx, { type: 'raise', instrument: 'deposit_corp', amount: BN(150), termDays: 60 });
  expect(r.ok).toBe(true);
  ctx.day = 2; // дневной лимит привлечения нового дня свободен
  return { bank, ctx, style };
}

const loans = (ops: OperationInput[]) => ops.filter((o): o is Extract<OperationInput, { type: 'loan' }> => o.type === 'loan');

describe('бот: ход одного дня', () => {
  test('у трёх стилей разные названия и описания, значения заданы', () => {
    expect(STYLES.sort()).toEqual(['balanced', 'bold', 'careful']);
    const names = STYLES.map((s) => BOT_STYLES[s].name);
    expect(new Set(names).size).toBe(3);
    for (const s of STYLES) expect(BOT_STYLES[s].blurb.length).toBeGreaterThan(20);
  });

  test('игра не идёт, банк без лицензии — бот ничего не делает', () => {
    const a = rich();
    expect(planBotDay(a.bank, { ...a.ctx, status: 'paused' }, a.style)).toEqual([]);
    expect(planBotDay(a.bank, { ...a.ctx, status: 'draft' }, a.style)).toEqual([]);
    a.bank.status = 'revoked';
    expect(planBotDay(a.bank, a.ctx, a.style)).toEqual([]);
  });

  test('при свободных деньгах выдаёт не больше двух кредитов, каждый проводится движком и не создаёт нарушений', () => {
    for (const style of STYLES) {
      const { bank, ctx } = rich(style);
      const plan = planBotDay(bank, ctx, style);
      const ls = loans(plan);
      expect(ls.length, style).toBeGreaterThan(0);
      expect(ls.length, style).toBeLessThanOrEqual(2);
      expect(new Set(ls.map((l) => l.borrowerId)).size, style).toBe(ls.length); // разным заёмщикам
      for (const l of ls) {
        const br = ctx.borrowers.find((b) => b.id === l.borrowerId)!;
        expect(l.amount.gte(BN(1)), style).toBe(true);
        expect(l.amount.mod(BN('0.5')).isZero(), style).toBe(true);
        expect(l.rate.lte(maxBorrowerRate(br, ctx)), style).toBe(true);
        expect(l.termDays, style).toBeLessThanOrEqual(ctx.config.loanTypes[l.loanType].maxDays);
        expect(br.collaterals, style).toContain(l.collateral);
        expect(ctx.config.loanTypes[l.loanType].collaterals, style).toContain(l.collateral);
      }
      for (const op of plan) {
        const r = applyOperation(bank, ctx, op);
        expect(r.ok, `${style}: ${JSON.stringify((r as { blockers?: unknown }).blockers)}`).toBe(true);
      }
      expect(computeNorms(bank, ctx).filter((n) => !n.ok).map((n) => n.key), style).toEqual([]);
    }
  });

  test('«осторожный» даёт кредиты только заёмщикам A и B; «смелый» выбирает самую высокую ставку', () => {
    const careful = rich('careful');
    const bold = rich('bold');
    const cl = loans(planBotDay(careful.bank, careful.ctx, 'careful'));
    const bl = loans(planBotDay(bold.bank, bold.ctx, 'bold'));
    for (const l of cl) expect(['A', 'B']).toContain(careful.ctx.borrowers.find((b) => b.id === l.borrowerId)!.rating);
    expect(bl[0].rate.gt(cl[0].rate)).toBe(true);
    const ratings = bl.map((l) => bold.ctx.borrowers.find((b) => b.id === l.borrowerId)!.rating);
    expect(ratings.some((x) => x === 'C' || x === 'D')).toBe(true);
  });

  test('один заёмщик не получает больше доли лимита крупного риска: повторные дни не нарушают норматив', () => {
    for (const style of STYLES) {
      const { bank, ctx } = rich(style);
      for (let day = 2; day < 12; day++) {
        ctx.day = day;
        for (const op of planBotDay(bank, ctx, style)) applyOperation(bank, ctx, op);
        // деньги для следующего дня
        applyOperation(bank, ctx, { type: 'raise', instrument: 'deposit_corp', amount: BN(40), termDays: 60 });
      }
      const large = computeNorms(bank, ctx).find((n) => n.key === 'large_exposure')!;
      expect(large.ok, style).toBe(true);
    }
  });

  test('свободных денег нет — привлекает розничный депозит на 30 дней (не больше дневного лимита), кредитов не выдаёт', () => {
    const { bank, ctx } = fresh();
    ctx.day = 2;
    // деньги вложены в облигации: свободных почти нет
    const bonds = applyOperation(bank, ctx, { type: 'bond_buy', termDays: 30, face: BN(135) });
    expect(bonds.ok).toBe(true);
    const plan = planBotDay(bank, ctx, 'balanced');
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ type: 'raise', instrument: 'deposit_retail', termDays: 30 });
    expect((plan[0] as { amount: Decimal }).amount.eq(BN(10))).toBe(true); // «взвешенный» растёт на 10 млрд в день
    ctx.config.limits.dailyRaise.deposit_retail = BN(8);
    expect((planBotDay(bank, ctx, 'balanced')[0] as { amount: Decimal }).amount.eq(BN(8))).toBe(true);
    ctx.config.limits.dailyRaise.deposit_retail = BN('0.5');
    expect(planBotDay(bank, ctx, 'balanced')).toEqual([]); // лимит меньше минимального лота
  });

  test('разрыв в ближайшие дни: единственное действие — самый дешёвый исполнимый вариант из календаря', () => {
    const { bank, ctx } = fresh();
    ctx.day = 2;
    bank.flows.push({ id: 'gap-1', bankId: bank.id, dealId: null, dueDay: ctx.day + 1, kind: 'principal', direction: 'out', amount: BN(170), status: 'scheduled', memo: 'Тестовый платёж', paidDay: null });
    const sols = solveAllGaps(bank, ctx, { interbankBestRate: null });
    expect(sols.length).toBeGreaterThan(0);
    expect(sols[0].gap.startDay).toBeLessThanOrEqual(ctx.day + 5);
    const best = sols[0].solution.options.filter((o) => o.available && o.executable && o.input).sort((a, b) => a.cost.comparedTo(b.cost))[0];
    const plan = planBotDay(bank, ctx, 'balanced');
    expect(plan).toHaveLength(1);
    expect(plan[0]).toEqual(best.input);
  });

  test('из нескольких вариантов закрытия разрыва берёт самый дешёвый среди тех, что проводятся кнопкой', () => {
    const o = (kind: string, cost: number, over: Partial<{ available: boolean; executable: boolean; input: unknown }> = {}) =>
      ({ kind, cost: BN(cost), available: true, executable: true, input: { type: kind }, ...over });
    const opts = [o('repo', 30), o('extend_deposit', 5), o('sell_bonds', 12), o('interbank', 1, { input: null }), o('cut_lending', 0, { executable: false }), o('cheap_but_off', 2, { available: false })];
    expect(cheapestExecutable(opts)!.kind).toBe('extend_deposit');
    expect(cheapestExecutable(opts.filter((x) => x.kind !== 'extend_deposit'))!.kind).toBe('sell_bonds');
    expect(cheapestExecutable([o('x', 1, { input: null })])).toBeNull();
    expect(cheapestExecutable([])).toBeNull();
  });

  test('разрыв, который нечем закрыть кнопкой (репо не хватает залога): берёт недостающее у населения', () => {
    const { bank, ctx } = fresh();
    ctx.day = 2;
    bank.flows.push({ id: 'gap-3', bankId: bank.id, dealId: null, dueDay: ctx.day + 1, kind: 'principal', direction: 'out', amount: BN(190), status: 'scheduled', memo: 'Тестовый платёж', paidDay: null });
    const first = solveAllGaps(bank, ctx, { interbankBestRate: null })[0];
    expect(first.gap.startDay).toBeLessThanOrEqual(ctx.day + 5);
    const sol = first.solution;
    expect(sol.options.some((o) => o.available && o.executable && o.input)).toBe(false);
    const plan = planBotDay(bank, ctx, 'balanced');
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ type: 'raise', instrument: 'deposit_retail', termDays: 30 });
    expect((plan[0] as { amount: Decimal }).amount.gte(sol.need)).toBe(true);
    expect(applyOperation(bank, ctx, plan[0]).ok).toBe(true);
    expect(solveAllGaps(bank, ctx, { interbankBestRate: null })).toEqual([]); // разрыв закрыт
  });

  test('далёкий разрыв (больше пяти дней) пока не трогает: бот живёт обычным днём', () => {
    const { bank, ctx } = fresh();
    ctx.day = 2;
    bank.flows.push({ id: 'gap-2', bankId: bank.id, dealId: null, dueDay: ctx.day + 20, kind: 'principal', direction: 'out', amount: BN(400), status: 'scheduled', memo: 'Тестовый платёж', paidDay: null });
    const plan = planBotDay(bank, ctx, 'balanced');
    const gapOps = plan.filter((o) => o.type === 'repo' || o.type === 'bond_sell');
    expect(gapOps).toEqual([]);
  });

  test('нарушен хотя бы один норматив — бот ничего не наращивает', () => {
    const { bank, ctx } = fresh();
    ctx.day = 2;
    applyOperation(bank, ctx, { type: 'raise', instrument: 'deposit_corp', amount: BN(150), termDays: 60 });
    const br = ctx.borrowers.find((b) => b.id === 'b01')!;
    const big = applyOperation(bank, ctx, { type: 'loan', loanType: br.loanTypes[0], borrowerId: br.id, amount: BN(120), rate: maxBorrowerRate(br, ctx).minus(D('0.02')), termDays: 30, collateral: br.collaterals[0], paymentMode: 'at_maturity' });
    expect(big.ok).toBe(true);
    expect(computeNorms(bank, ctx).some((n) => !n.ok)).toBe(true);
    expect(planBotDay(bank, ctx, 'bold')).toEqual([]);
  });

  test('одинаковое состояние — одинаковый план (никакой случайности)', () => {
    for (const style of STYLES) {
      const a = rich(style);
      const b = rich(style);
      expect(JSON.stringify(planBotDay(a.bank, a.ctx, style))).toBe(JSON.stringify(planBotDay(b.bank, b.ctx, style)));
    }
  });
});
