import { beforeEach, describe, expect, test } from 'vitest';
import { BN } from '../src/engine/money';
import { defaultConfig } from '../src/engine/config';
import { maxBorrowerRate } from '../src/engine/assets';
import { forecastCash } from '../src/engine/calendar';
import { closeDayForGame } from '../src/engine/day';
import { balanceOf, balanceSheet } from '../src/engine/ledger';
import { computeNorms } from '../src/engine/norms';
import { previewOperation } from '../src/engine/operations';
import { earningsReport } from '../src/engine/pnl';
import { applyOperation } from '../src/engine/operations';
import { fundingQuote } from '../src/engine/pricing';
import { createInitialBank, defaultBorrowers } from '../src/engine/seed';
import type { BankState, GameContext } from '../src/engine/types';
import { expectBalanced, makeCtx } from './helpers';

let ctx: GameContext;
const mkBanks = (n = 5): BankState[] => Array.from({ length: n }, (_, i) => createInitialBank(ctx, { id: `b${i + 1}`, name: `Банк ${i + 1}`, variant: i }));

beforeEach(() => {
  ctx = makeCtx({ config: defaultConfig(), borrowers: defaultBorrowers() });
});

describe('каталог заёмщиков', () => {
  test('20 заёмщиков, все четыре рейтинга, спрос и ставки согласованы с настройками', () => {
    const list = defaultBorrowers();
    expect(list).toHaveLength(20);
    expect(new Set(list.map((b) => b.id)).size).toBe(20);
    expect(new Set(list.map((b) => b.rating))).toEqual(new Set(['A', 'B', 'C', 'D']));
    const cfg = defaultConfig();
    for (const b of list) {
      expect(b.demandLimit.gt(0)).toBe(true);
      expect(b.maxRateBase.eq(cfg.maxRateByRating[b.rating])).toBe(true);
      expect(b.loanTypes.length).toBeGreaterThan(0);
      expect(b.collaterals.length).toBeGreaterThan(0);
      for (const lt of b.loanTypes) {
        expect(cfg.loanTypes[lt], `${b.id}: ${lt}`).toBeDefined();
        expect(cfg.loanTypes[lt].collaterals.some((c) => b.collaterals.includes(c)), `${b.id}: общее обеспечение`).toBe(true);
      }
      for (const c of b.collaterals) expect(cfg.lgd[c], `${b.id}: ${c}`).toBeDefined();
    }
  });
});

describe('стартовый банк', () => {
  test('баланс и подучёт сходятся для всех вариантов; прибыль в начале равна нулю', () => {
    for (const b of mkBanks()) {
      expectBalanced(b);
      expect(balanceSheet(b).profit.isZero()).toBe(true);
      expect(earningsReport(b, ctx).netProfit.isZero()).toBe(true);
      const bs = balanceSheet(b);
      expect(bs.assets.gt(BN(700)) && bs.assets.lt(BN(1000))).toBe(true);
      const capital = bs.equity.plus(bs.profit);
      expect(capital.gt(BN(140)) && capital.lt(BN(160))).toBe(true);
    }
  });

  test('все нормативы выполнены с запасом не менее 10%', () => {
    for (const b of mkBanks()) {
      for (const n of computeNorms(b, ctx)) {
        expect(n.ok, `${b.id}/${n.key}`).toBe(true);
        if (n.value === null) continue;
        const margin = n.direction === 'min' ? n.value.gte(n.limit.times('1.1')) : n.value.lte(n.limit.times('0.9'));
        expect(margin, `${b.id}/${n.key}: ${n.value.toFixed(3)} при лимите ${n.limit.toFixed(2)}`).toBe(true);
      }
    }
  });

  test('календарь на первый месяц не пустой: есть и поступления, и выплаты', () => {
    for (const b of mkBanks()) {
      const days = forecastCash(b, ctx, 1, 30);
      const flows = days.flatMap((d) => [...d.inflows, ...d.outflows]);
      expect(flows.length).toBeGreaterThanOrEqual(8);
      expect(days.some((d) => d.inflows.length > 0)).toBe(true);
      expect(days.some((d) => d.outflows.length > 0)).toBe(true);
    }
  });

  test('варианты различаются (разные сроки), а не копии друг друга', () => {
    const [b0, b1] = mkBanks(2);
    const sig = (b: BankState) => forecastCash(b, ctx, 1, 30).map((d) => d.net.toFixed(0)).join('|');
    expect(sig(b0)).not.toBe(sig(b1));
  });

  test('пять банков делят спрос заёмщиков, не превышая лимитов', () => {
    mkBanks(5);
    for (const b of ctx.borrowers) {
      const used = ctx.borrowerUsage[b.id];
      if (used) expect(used.lte(b.demandLimit), b.id).toBe(true);
    }
  });

  test('без вмешательства игроков 30 дней: никто не получил аварийный кредит, не нарушил нормативы и не потерял лицензию', () => {
    const banks = mkBanks(5);
    for (let day = 1; day <= 30; day++) {
      ctx.day = day;
      const res = closeDayForGame(banks, ctx);
      for (const b of banks) {
        expect(res[b.id].emergencyDrawn.isZero(), `день ${day} ${b.id}: аварийный`).toBe(true);
        expect(res[b.id].violations, `день ${day} ${b.id}: нарушения`).toEqual([]);
        expect(b.status).toBe('active');
        expectBalanced(b);
      }
    }
    for (const b of banks) expect(balanceOf(b, 'CASH').gt(0)).toBe(true);
  });
});

describe('калибровка: что выгодно, а что нет', () => {
  test('рыночный кредит заёмщику B на 30 дней — прибыльный', () => {
    const [b] = mkBanks(1);
    const br = ctx.borrowers.find((x) => x.rating === 'B' && x.collaterals.includes('none') && x.loanTypes.includes('corporate'))!;
    const p = previewOperation(b, ctx, { type: 'loan', loanType: 'corporate', borrowerId: br.id, amount: BN(40), rate: maxBorrowerRate(br, ctx), termDays: 30, collateral: 'none', paymentMode: 'at_maturity' });
    expect(p.ok, p.blockers.map((x) => x.message).join('; ')).toBe(true);
    expect(p.loan!.netExpected.gt(0)).toBe(true);
    expect(p.loan!.verdict).toBe('good');
  });

  test('кредит заёмщику D без залога по его предельной ставке — убыточный', () => {
    const [b] = mkBanks(1);
    const br = ctx.borrowers.find((x) => x.rating === 'D' && x.collaterals.includes('none') && x.loanTypes.includes('corporate'))!;
    const p = previewOperation(b, ctx, { type: 'loan', loanType: 'corporate', borrowerId: br.id, amount: BN(40), rate: maxBorrowerRate(br, ctx), termDays: 30, collateral: 'none', paymentMode: 'at_maturity' });
    expect(p.ok, p.blockers.map((x) => x.message).join('; ')).toBe(true);
    expect(p.loan!.netExpected.lt(0)).toBe(true);
    expect(p.loan!.verdict).toBe('bad');
  });
});

describe('первый день игры', () => {
  test('стартовые сделки не съедают дневные лимиты привлечения: студент может привлечь деньги в день 1', () => {
    const [b] = mkBanks(1);
    const cfg = ctx.config.limits.dailyRaise;
    for (const instrument of ['deposit_retail', 'deposit_corp', 'current_account', 'bond_issue']) {
      expect(fundingQuote(b, ctx, instrument, 30, false).limitLeftToday!.eq(cfg[instrument]), instrument).toBe(true);
    }
  });

  test('пример из ТЗ: привлечь 200 млрд на 30 дней в первый день проходит', () => {
    const [b] = mkBanks(1);
    const r = applyOperation(b, ctx, { type: 'raise', instrument: 'deposit_corp', amount: BN(200), termDays: 30 });
    expect(r.ok, JSON.stringify((r as { blockers?: unknown }).blockers)).toBe(true);
    expect(applyOperation(b, ctx, { type: 'raise', instrument: 'deposit_retail', amount: BN(150), termDays: 30 }).ok).toBe(true);
  });

  test('а свои сегодняшние привлечения лимит по-прежнему уменьшают', () => {
    const [b] = mkBanks(1);
    applyOperation(b, ctx, { type: 'raise', instrument: 'deposit_corp', amount: BN(200), termDays: 30 });
    expect(fundingQuote(b, ctx, 'deposit_corp', 30, false).limitLeftToday!.eq(BN(100))).toBe(true);
  });
});
