import type Decimal from 'decimal.js';
import { openInterbankLend } from './assets';
import { openLiability } from './deals';
import { balanceOf, cloneBank } from './ledger';
import { parseAmount } from './money';
import { computeNorms, normImpact } from './norms';
import { msg } from './ru';
import type { BankState, Blocker, Day, GameContext } from './types';

export interface MarketOrder {
  id: string; gameId: string; bankId: string; side: 'offer' | 'request';
  amount: Decimal; remaining: Decimal; rate: Decimal; termDays: number;
  status: 'open' | 'filled' | 'cancelled'; createdDay: Day;
}

const rejected = (code: string, message: string) => ({ ok: false as const, blockers: [{ code, message }] });

/** Проверка новой заявки. Денег под заявку не резервируется — их наличие проверяется в момент принятия. */
export function validateOrder(
  bank: BankState,
  ctx: GameContext,
  o: { side: 'offer' | 'request'; amount: Decimal; rate: Decimal; termDays: number },
): Blocker[] {
  if (ctx.status !== 'running') return [{ code: 'game_not_running', message: msg.gameNotRunning(ctx.status) }];
  if (bank.status !== 'active') return [{ code: 'bank_revoked', message: msg.bankRevoked() }];
  if (!parseAmount(o.amount)) return [{ code: 'bad_amount', message: msg.badAmount() }];
  const lot = ctx.config.limits.minLot;
  if (o.amount.lt(lot)) return [{ code: 'bad_lot', message: msg.badLot(lot) }];
  if (o.rate.lte(0) || o.rate.gte(1)) return [{ code: 'bad_rate', message: msg.badRate() }];
  const t = ctx.config.limits.terms.interbank;
  if (!Number.isInteger(o.termDays) || o.termDays < t.min || o.termDays > t.max) {
    return [{ code: 'bad_term', message: msg.badTerm(t.min, t.max) }];
  }
  return [];
}

/**
 * Принятие заявки целиком или частично. Одним действием проводит зеркальные сделки у обоих банков;
 * при любом отказе ни один из банков не меняется.
 * `offer` — владелец даёт в долг, `request` — владелец просит деньги.
 */
export function acceptOrder(
  order: MarketOrder,
  taker: BankState,
  owner: BankState,
  ctx: GameContext,
  amount: Decimal,
): { ok: true; order: MarketOrder } | { ok: false; blockers: Blocker[] } {
  if (ctx.status !== 'running') return rejected('game_not_running', msg.gameNotRunning(ctx.status));
  if (taker.status !== 'active') return rejected('bank_revoked', msg.bankRevoked());
  if (owner.status !== 'active') return rejected('counterparty_revoked', msg.counterpartyRevoked());
  if (order.status !== 'open') return rejected('order_closed', msg.orderClosed());
  if (taker.id === owner.id) return rejected('own_order', msg.ownOrder());
  if (!parseAmount(amount)) return rejected('bad_amount', msg.badAmount());
  if (amount.gt(order.remaining)) return rejected('amount_too_big', msg.amountTooBig(order.remaining));
  const lot = ctx.config.limits.minLot;
  if (amount.lt(lot) && !amount.eq(order.remaining)) return rejected('bad_lot', msg.badLot(lot));

  const lender = order.side === 'offer' ? owner : taker;
  const borrower = order.side === 'offer' ? taker : owner;
  const cash = balanceOf(lender, 'CASH');
  if (cash.lt(amount)) return rejected('no_cash', msg.lenderNoCash(amount, cash));

  // Нормативы в режиме «запрещено» действуют и на межбанке: проверяем сделку на копиях обоих банков.
  const simCtx = { ...ctx, market: { ...ctx.market }, borrowerUsage: { ...ctx.borrowerUsage } };
  const simLender = cloneBank(lender);
  const simBorrower = cloneBank(borrower);
  openInterbankLend(simLender, simCtx, { counterpartyId: borrower.id, amount, rate: order.rate, termDays: order.termDays });
  openLiability(simBorrower, simCtx, { kind: 'interbank_borrow', amount, rate: order.rate, termDays: order.termDays, counterpartyId: lender.id });
  for (const [real, sim] of [[lender, simLender], [borrower, simBorrower]] as const) {
    const before = computeNorms(real, ctx);
    const after = computeNorms(sim, simCtx);
    const bad = normImpact(before, after, ctx.config).find((i) => i.newViolation && after.find((n) => n.key === i.key)!.mode === 'forbid');
    if (bad) return rejected('norm_forbidden', msg.normForbiddenFor(after.find((n) => n.key === bad.key)!.label, real.name));
  }

  const lent = openInterbankLend(lender, ctx, { counterpartyId: borrower.id, amount, rate: order.rate, termDays: order.termDays });
  const borrowed = openLiability(borrower, ctx, {
    kind: 'interbank_borrow', amount, rate: order.rate, termDays: order.termDays, counterpartyId: lender.id,
  });
  lent.meta.pairId = borrowed.id;
  borrowed.meta.pairId = lent.id;
  const remaining = order.remaining.minus(amount);
  return { ok: true, order: { ...order, remaining, status: remaining.isZero() ? 'filled' : 'open' } };
}

/** Лучшая ставка на доске для заёмщика (самая низкая среди предложений) или для кредитора (самая высокая среди запросов) на тот же срок. */
export function bestRate(orders: MarketOrder[], side: 'offer' | 'request', termDays: number): Decimal | null {
  const rates = orders.filter((o) => o.status === 'open' && o.side === side && o.termDays === termDays).map((o) => o.rate);
  if (!rates.length) return null;
  return rates.reduce((best, r) => (side === 'offer' ? (r.lt(best) ? r : best) : (r.gt(best) ? r : best)));
}

/** Простой индикатор надёжности банка для партнёров: по числу нарушенных нормативов. */
export function reliability(bank: BankState, ctx: GameContext): 'green' | 'yellow' | 'red' {
  if (bank.status !== 'active') return 'red';
  const violated = computeNorms(bank, ctx).filter((n) => !n.ok).length;
  return violated === 0 ? 'green' : violated === 1 ? 'yellow' : 'red';
}
