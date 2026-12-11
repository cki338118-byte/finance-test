import type Decimal from 'decimal.js';
import { formatSum } from '../lib/format';
import { markBonds } from './assets';
import { accrueDeal, settleFlow } from './deals';
import { coverShortfall, pushNews } from './emergency';
import { applyEvent, autoInspection } from './events';
import { balanceOf, balanceSheet, postEntry } from './ledger';
import { ZERO, round2 } from './money';
import { checkLicense, revokeLicense } from './license';
import { capitalOf, computeNorms, penaltyFor, snapshot } from './norms';
import type { BankState, CashFlow, Day, GameContext, Snapshot, Violation } from './types';

export interface DayCloseResult {
  day: Day; accrued: Decimal; paidIn: Decimal; paidOut: Decimal; emergencyDrawn: Decimal; fines: Decimal;
  violations: Violation[]; revoked: boolean; snapshot: Snapshot | null;
}

const emptyResult = (day: Day): DayCloseResult => ({
  day, accrued: ZERO, paidIn: ZERO, paidOut: ZERO, emergencyDrawn: ZERO, fines: ZERO, violations: [], revoked: false, snapshot: null,
});

/**
 * Закрытие игрового дня для одного банка (дизайн §6.6): начисления → плановые платежи (поступления, потом выплаты)
 * → аварийный кредит при нехватке → нормативы и штрафы → счётчики. Повторный вызов за тот же день ничего не делает.
 */
export function closeDayForBank(bank: BankState, ctx: GameContext): DayCloseResult {
  const day = ctx.day;
  const result = emptyResult(day);
  if (bank.lastClosedDay >= day) return result;
  if (bank.status === 'revoked') {
    bank.lastClosedDay = day;
    return result;
  }

  // 1. Начисления: проценты, переоценка облигаций, расходы на содержание
  for (const d of bank.deals) result.accrued = result.accrued.plus(accrueDeal(bank, ctx, d, day));
  markBonds(bank, ctx, day);
  const assets = balanceSheet(bank).assets;
  const opex = assets.gt(0) ? round2(assets.times(ctx.config.opexAnnualRate).div(365)) : ZERO;
  if (opex.gt(0)) {
    postEntry(bank, {
      day, kind: 'opex_accrual', memo: 'Расходы на содержание банка',
      lines: [{ account: 'EXP_OPEX', amount: opex }, { account: 'OPEX_PAYABLE', amount: opex.neg() }],
    }, ctx);
  }

  // 2. Плановые платежи дня: сначала поступления, потом выплаты
  const due: CashFlow[] = bank.flows
    .filter((f) => f.status === 'scheduled' && f.dueDay <= day)
    .sort((a, b) => (a.direction === b.direction ? a.dueDay - b.dueDay : a.direction === 'in' ? -1 : 1));
  let emergencyRepaid = ZERO;
  for (const f of due) {
    const deal = f.dealId ? bank.deals.find((d) => d.id === f.dealId) : undefined;
    settleFlow(bank, ctx, f);
    if (f.direction === 'in') result.paidIn = result.paidIn.plus(f.amount);
    else result.paidOut = result.paidOut.plus(f.amount);
    if (deal?.kind === 'emergency' && f.kind === 'principal') emergencyRepaid = emergencyRepaid.plus(f.amount);
  }
  if (day % ctx.config.daysInMonth === 0) {
    const payable = balanceOf(bank, 'OPEX_PAYABLE');
    if (payable.gt(0)) {
      postEntry(bank, {
        day, kind: 'opex_payment', memo: 'Оплата расходов на содержание',
        lines: [{ account: 'OPEX_PAYABLE', amount: payable }, { account: 'CASH', amount: payable.neg() }],
      }, ctx);
      result.paidOut = result.paidOut.plus(payable);
    }
  }

  // 3. Нехватка денег → аварийный кредит
  const first = coverShortfall(bank, ctx, emergencyRepaid, true);
  result.emergencyDrawn = first.drawn;
  result.fines = first.fine;

  // 4. Нормативы и штрафы
  for (const n of computeNorms(bank, ctx)) {
    if (n.ok) continue;
    const fine = penaltyFor(n, ctx.config);
    const v: Violation = {
      id: ctx.newId(), bankId: bank.id, day, norm: n.key, value: n.value, limit: n.limit, shortfall: n.shortfall, fine, reason: n.message,
    };
    bank.violations.push(v);
    bank.pending.violationsNew.push(v);
    result.violations.push(v);
    result.fines = result.fines.plus(fine);
    postEntry(bank, {
      day, kind: 'fine_norm', memo: `Штраф: ${n.label}`,
      lines: [{ account: 'EXP_FINES', amount: fine }, { account: 'CASH', amount: fine.neg() }],
    }, ctx);
    pushNews(bank, ctx, 'fine', fine.gt(0) ? `Штраф ${formatSum(fine)}. ${n.message}` : `Нарушение норматива: ${n.message} Штраф не назначен.`);
  }
  // штрафы сами могли увести деньги в минус — покрываем без дополнительного штрафа
  const second = coverShortfall(bank, ctx, ZERO, false);
  result.emergencyDrawn = result.emergencyDrawn.plus(second.drawn);

  // предложения вкладчиков, срок которых истёк
  for (const o of bank.offers) {
    if (o.status === 'open' && day >= o.expiresDay) {
      o.status = 'expired';
      bank.pending.offersTouched.add(o.id);
    }
  }

  // 5. Счётчики для проверки лицензии
  bank.emergencyStreak = balanceOf(bank, 'EMERGENCY').gt(0) ? bank.emergencyStreak + 1 : 0;
  const car = computeNorms(bank, ctx).find((n) => n.key === 'car');
  bank.lowCarStreak = car && car.value !== null && car.value.lt(ctx.config.license.carMin) ? bank.lowCarStreak + 1 : 0;
  bank.lowCapitalStreak = capitalOf(bank).lt(ctx.config.license.minCapital) ? bank.lowCapitalStreak + 1 : 0;
  bank.lastClosedDay = day;
  bank.pending.bankTouched = true;
  result.snapshot = snapshot(bank, ctx);
  return result;
}

/**
 * Закрытие дня для всех банков игры: банки по очереди (по id), затем проверка лицензий
 * (отзыв затрагивает кредиторов, поэтому делается после того, как закрыты все банки).
 */
export function closeDayForGame(banks: BankState[], ctx: GameContext): Record<string, DayCloseResult> {
  const ordered = [...banks].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const results: Record<string, DayCloseResult> = {};
  for (const b of ordered) results[b.id] = closeDayForBank(b, ctx);
  for (const b of ordered) {
    if (ctx.options.autoInspection && b.status === 'active' && autoInspection(b, ctx)) applyEvent([b], ctx, { type: 'inspection', bankIds: [b.id] });
  }
  for (const b of ordered) {
    if (b.status !== 'active') continue;
    const lic = checkLicense(b, ctx);
    if (lic.revoke) {
      revokeLicense(banks, b, ctx, lic.reason ?? undefined);
      results[b.id].revoked = true;
    }
  }
  return results;
}
