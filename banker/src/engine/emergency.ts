import type Decimal from 'decimal.js';
import { formatSum } from '../lib/format';
import { openLiability } from './deals';
import { balanceOf, postEntry } from './ledger';
import { ZERO, round2 } from './money';
import type { BankState, GameContext } from './types';

export function pushNews(bank: BankState, ctx: GameContext, kind: string, text: string): void {
  bank.pending.newsNew.push({ gameId: ctx.gameId, bankId: bank.id, day: ctx.day, kind, text });
}

/**
 * Если денег не хватает — банк автоматически берёт аварийный кредит регулятора (на 1 день, под высокую ставку).
 * Штраф 1% начисляется только на «новый» долг: сумма, которая не покрывает возврат прежнего аварийного кредита.
 */
export function coverShortfall(bank: BankState, ctx: GameContext, rolled: Decimal, withFine: boolean): { drawn: Decimal; fine: Decimal } {
  const cash = balanceOf(bank, 'CASH');
  if (cash.gte(0)) return { drawn: ZERO, fine: ZERO };
  const shortage = cash.neg();
  const newDebt = shortage.minus(rolled).gt(0) ? shortage.minus(rolled) : ZERO;
  const fine = withFine ? round2(newDebt.times(ctx.config.rates.emergencyFine)) : ZERO;
  if (fine.gt(0)) {
    postEntry(bank, {
      day: ctx.day, kind: 'fine_emergency', memo: 'Штраф за кассовый разрыв',
      lines: [{ account: 'EXP_FINES', amount: fine }, { account: 'CASH', amount: fine.neg() }],
    }, ctx);
    pushNews(bank, ctx, 'fine', `Штраф ${formatSum(fine)} за кассовый разрыв: не хватило денег на платежи, банк получил аварийный кредит регулятора.`);
  }
  openLiability(bank, ctx, {
    kind: 'emergency', amount: shortage.plus(fine), rate: ctx.config.rates.emergencyRate, startDay: ctx.day + 1, termDays: 1,
    counterpartyId: 'regulator',
  });
  if (!withFine || newDebt.gt(0)) {
    pushNews(bank, ctx, 'emergency', `Не хватило ${formatSum(shortage)} на платежи. Банк получил аварийный кредит регулятора под ${ctx.config.rates.emergencyRate.times(100).toFixed(0)}% годовых.`);
  }
  return { drawn: shortage.plus(fine), fine };
}
