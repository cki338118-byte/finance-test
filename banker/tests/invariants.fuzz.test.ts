import { describe, expect, test } from 'vitest';
import { BN, D, ZERO } from '../src/engine/money';
import { defaultConfig } from '../src/engine/config';
import { maxBorrowerRate } from '../src/engine/assets';
import { unpaidInterest } from '../src/engine/deals';
import { closeDayForGame } from '../src/engine/day';
import { dashboard } from '../src/engine/dashboard';
import { applyEvent, type GameEvent } from '../src/engine/events';
import { balanceOf } from '../src/engine/ledger';
import { acceptOrder, validateOrder, type MarketOrder } from '../src/engine/market';
import { applyOperation } from '../src/engine/operations';
import { earningsReport } from '../src/engine/pnl';
import { assessRisks } from '../src/engine/risks';
import { rand01 } from '../src/engine/rng';
import { createInitialBank, defaultBorrowers } from '../src/engine/seed';
import type { BankState, GameContext, OperationInput } from '../src/engine/types';
import { expectBalanced, makeCtx } from './helpers';

const SEEDS = [1, 2, 3, 42, 2026];

/** Одна игра: 3 банка по 30 дней, случайные операции и события. Все решения берутся из детерминированного ГСЧ по зерну. */
function playGame(seed: number) {
  let ctx: GameContext = makeCtx({ config: defaultConfig(), borrowers: defaultBorrowers(), seed });
  const banks: BankState[] = [0, 1, 2].map((i) => createInitialBank(ctx, { id: `b${i + 1}`, name: `Банк ${i + 1}`, variant: i }));
  const orders: MarketOrder[] = [];
  let applied = 0;
  let blocked = 0;
  let orderSeq = 0;

  for (let day = 1; day <= 30; day++) {
    ctx.day = day;
    const pick = (key: string, n: number) => Math.floor(rand01(seed, day, key) * n);

    // события администратора: во всех играх по три «событийных» дня, вместе покрывающие все виды событий
    const dayEvents: Record<number, GameEvent[]> = {
      8: [
        { type: 'mass_withdrawal', share: D('0.1'), bankIds: ['b1', 'b2', 'b3'] },
        { type: 'borrower_default', borrowerId: ctx.borrowers[pick('ev-b', 20)].id },
      ],
      15: [
        { type: 'fx_change', newRate: ctx.fxRate.plus(300) },
        { type: 'early_repayment', borrowerId: ctx.borrowers[pick('ev-e', 20)].id },
        { type: 'big_depositor', bankId: `b${1 + pick('ev-d', 3)}`, amount: BN(40), termDays: 15, rate: D('0.17'), expiresDay: day + 2 },
        { type: 'inspection', bankIds: ['b1', 'b2', 'b3'] },
      ],
      22: [
        { type: 'mass_withdrawal', share: D('0.45'), bankIds: [`b${1 + pick('ev-w', 3)}`] },
        { type: 'crisis', severity: 1 },
        { type: 'rate_hike', deltaRate: D('0.01') },
      ],
    };
    for (const ev of dayEvents[day] ?? []) {
      ctx = applyEvent(banks, ctx, ev).ctx;
      for (const b of banks) expectBalanced(b);
    }

    for (const bank of banks) {
      if (bank.status !== 'active') continue;
      const n = pick(`n:${bank.id}`, 4);
      for (let i = 0; i < n; i++) {
        const key = `${bank.id}:${i}`;
        const amount = BN(5 + pick(`amt:${key}`, 40));
        const choice = pick(`op:${key}`, 11);
        let input: OperationInput | null = null;
        switch (choice) {
          case 0: input = { type: 'raise', instrument: 'deposit_retail', amount, termDays: 7 + pick(`t:${key}`, 50), fx: pick(`fx:${key}`, 4) === 0 }; break;
          case 1: input = { type: 'raise', instrument: 'deposit_corp', amount, termDays: 7 + pick(`t:${key}`, 50) }; break;
          case 2: input = { type: 'raise', instrument: 'current_account', amount }; break;
          case 3: input = { type: 'raise', instrument: 'bond_issue', amount: amount.plus(BN(20)), termDays: 14 + pick(`t:${key}`, 40) }; break;
          case 4: {
            const br = ctx.borrowers[pick(`br:${key}`, ctx.borrowers.length)];
            const lt = br.loanTypes[0];
            const allowed = ctx.config.loanTypes[lt].collaterals.filter((c) => br.collaterals.includes(c));
            input = {
              type: 'loan', loanType: lt, borrowerId: br.id, amount, rate: maxBorrowerRate(br, ctx).minus(D('0.01')),
              termDays: 5 + pick(`t:${key}`, 40), collateral: allowed[pick(`c:${key}`, allowed.length)],
              paymentMode: pick(`m:${key}`, 2) === 0 ? 'interest_day' : 'at_maturity',
            };
            break;
          }
          case 5: input = { type: 'bond_buy', termDays: 7 + pick(`t:${key}`, 60), face: amount }; break;
          case 6: {
            const lots = bank.deals.filter((d) => d.kind === 'bond_holding' && d.status === 'active');
            if (lots.length) input = { type: 'bond_sell', lotId: lots[pick(`l:${key}`, lots.length)].id, face: BN(1 + pick(`f:${key}`, 20)) };
            break;
          }
          case 7: input = { type: 'repo', amount, termDays: 1 + pick(`t:${key}`, 20) }; break;
          case 8: {
            const deps = bank.deals.filter((d) => (d.kind === 'deposit_corp' || d.kind === 'deposit_retail') && d.status === 'active');
            if (deps.length) input = { type: 'extend_deposit', dealId: deps[pick(`d:${key}`, deps.length)].id, extraDays: 1 + pick(`t:${key}`, 10), amount: BN(1 + pick(`f:${key}`, 10)) };
            break;
          }
          case 9: input = { type: 'capital', amount: BN(1 + pick(`f:${key}`, 10)) }; break;
          default: {
            // межбанк: разместить заявку или принять чужую
            const open = orders.filter((o) => o.status === 'open' && o.bankId !== bank.id);
            if (open.length && pick(`take:${key}`, 2) === 0) {
              const o = open[pick(`o:${key}`, open.length)];
              const owner = banks.find((b) => b.id === o.bankId)!;
              const r = acceptOrder(o, bank, owner, ctx, o.remaining);
              if (r.ok) { orders[orders.indexOf(o)] = r.order; applied++; } else blocked++;
            } else {
              const o = { side: (pick(`s:${key}`, 2) === 0 ? 'offer' : 'request') as 'offer' | 'request', amount: BN(2 + pick(`a:${key}`, 15)), rate: D('0.16'), termDays: 1 + pick(`t:${key}`, 20) };
              if (validateOrder(bank, ctx, o).length === 0) {
                orders.push({ id: `o${++orderSeq}`, gameId: ctx.gameId, bankId: bank.id, ...o, remaining: o.amount, status: 'open', createdDay: day });
                applied++;
              } else blocked++;
            }
          }
        }
        if (input) {
          const cashBefore = balanceOf(bank, 'CASH');
          const r = applyOperation(bank, ctx, input);
          if (r.ok) {
            applied++;
            // жёсткая граница: игрок не может уйти в минус по деньгам
            expect(balanceOf(bank, 'CASH').gte(0), `${bank.id} день ${day}: ${input.type}`).toBe(true);
          } else {
            blocked++;
            expect(balanceOf(bank, 'CASH').eq(cashBefore)).toBe(true); // отказ ничего не меняет
          }
        }
        expectBalanced(bank);
      }
    }

    const activeBefore = banks.filter((b) => b.status === 'active').length;
    closeDayForGame(banks, ctx);
    expect(banks.filter((b) => b.status === 'active').length).toBeLessThanOrEqual(activeBefore);

    for (const bank of banks) {
      expectBalanced(bank);
      expect(balanceOf(bank, 'CASH').gte(0), `${bank.id} день ${day}: деньги после закрытия`).toBe(true);
      expect(balanceOf(bank, 'EMERGENCY').gte(0)).toBe(true);
      expect(balanceOf(bank, 'OPEX_PAYABLE').gte(0)).toBe(true);
      for (const d of bank.deals) {
        expect(unpaidInterest(d).gte(0), `${bank.id}/${d.kind}: неотрицательные неоплаченные проценты`).toBe(true);
        expect(d.accrued.plus(D('0.01')).gte(d.paid.plus((d.meta.interestWrittenOff as typeof d.paid | undefined) ?? ZERO)), `${bank.id}/${d.kind}: выплачено больше начисленного`).toBe(true);
        if (bank.status === 'active' && d.status === 'repaid') {
          const open = bank.flows.some((f) => f.dealId === d.id && f.status === 'scheduled');
          if (!open) expect(unpaidInterest(d).isZero(), `${bank.id}/${d.kind}: погашенная сделка с долгом по процентам`).toBe(true);
        }
      }
      if (bank.status === 'active') {
        for (const f of bank.flows.filter((x) => x.status === 'scheduled')) expect(f.dueDay, `${bank.id}: просроченный платёж в календаре`).toBeGreaterThan(day);
      }
      // панель, риски и отчёт о прибыли не падают и не дают NaN
      const dash = dashboard(bank, { ...ctx, day: day + 1 });
      for (const k of dash.kpis) expect(k.value.isNaN(), k.key).toBe(false);
      for (const r of assessRisks(bank, { ...ctx, day: day + 1 })) expect(r.damage.isNaN(), r.key).toBe(false);
      expect(earningsReport(bank, ctx).netProfit.isNaN()).toBe(false);
    }

    if (banks.every((b) => b.status === 'active')) {
      const lend = banks.reduce((s, b) => s.plus(b.deals.filter((d) => d.kind === 'interbank_lend' && d.status === 'active').reduce((x, d) => x.plus(d.principal), ZERO)), ZERO);
      const borrow = banks.reduce((s, b) => s.plus(b.deals.filter((d) => d.kind === 'interbank_borrow' && d.status === 'active').reduce((x, d) => x.plus(d.principal), ZERO)), ZERO);
      expect(lend.eq(borrow), `день ${day}: межбанковские размещения и займы не совпали`).toBe(true);
    }
  }
  const entryKinds = new Set(banks.flatMap((b) => b.entries.map((e) => e.kind)));
  return { applied, blocked, banks, entryKinds };
}

describe('инварианты на случайных играх', () => {
  for (const seed of SEEDS) {
    test(`зерно ${seed}: 30 дней, 3 банка, баланс сходится после каждой операции и каждого дня`, () => {
      const { applied, blocked, banks } = playGame(seed);
      expect(applied).toBeGreaterThan(20); // игра действительно что-то делала
      expect(applied + blocked).toBeGreaterThan(40);
      for (const b of banks) expectBalanced(b);
    }, 180_000);
  }

  test('охват: во всех играх вместе встретились операции, события, штрафы и аварийные кредиты', () => {
    const all = new Set<string>();
    for (const seed of SEEDS) for (const k of playGame(seed).entryKinds) all.add(k);
    for (const kind of [
      'open_deposit_retail', 'open_deposit_corp', 'open_current_account', 'open_bond_issue', 'open_loan', 'buy_bond', 'sell_bond', 'open_repo',
      'capital_injection', 'accrual', 'pay_interest', 'repay_principal', 'receive_principal', 'mark_bond', 'provision_release', 'fine_norm',
      'mass_withdrawal', 'loan_default', 'loan_prepay', 'fx_revaluation', 'fine_inspection', 'provision_crisis',
      'open_interbank_lend', 'open_interbank_borrow', 'open_emergency',
    ]) expect(all.has(kind), `в случайных играх ни разу не было проводки «${kind}»`).toBe(true);
  }, 180_000);

  test('игра воспроизводима: одно зерно — одинаковый результат', () => {
    const a = playGame(7);
    const b = playGame(7);
    expect(a.applied).toBe(b.applied);
    expect(a.banks.map((x) => balanceOf(x, 'CASH').toFixed(2))).toEqual(b.banks.map((x) => balanceOf(x, 'CASH').toFixed(2)));
  }, 180_000);
});
