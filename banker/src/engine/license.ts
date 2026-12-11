import { formatPercent, formatSum } from '../lib/format';
import { cancelDealFlows, unpaidInterest } from './deals';
import { postEntry, touchDeal } from './ledger';
import { ZERO, round2 } from './money';
import { capitalOf } from './norms';
import type { BankState, Deal, GameContext } from './types';

/** Условия потери лицензии (работают отдельно от нормативов и не отключаются «готовностью платить штраф»). */
export function checkLicense(bank: BankState, ctx: GameContext): { revoke: boolean; reason: string | null } {
  const l = ctx.config.license;
  if (capitalOf(bank).lte(0)) {
    return { revoke: true, reason: 'собственный капитал банка стал нулевым или отрицательным — банк неплатёжеспособен' };
  }
  if (bank.lowCarStreak >= l.carDays) {
    return { revoke: true, reason: `достаточность капитала ниже ${formatPercent(l.carMin, 0)} уже ${bank.lowCarStreak} дн. подряд` };
  }
  if (bank.lowCapitalStreak >= l.minCapitalDays) {
    return { revoke: true, reason: `собственный капитал ниже минимального (${formatSum(l.minCapital)}) уже ${bank.lowCapitalStreak} дн. подряд` };
  }
  if (bank.emergencyStreak >= l.emergencyDays) {
    return { revoke: true, reason: `аварийный кредит регулятора не погашен ${bank.emergencyStreak} дн. подряд` };
  }
  return { revoke: false, reason: null };
}

function pairedLenderDeal(lender: BankState, borrowed: Deal, borrowerId: string): Deal | undefined {
  const byPair = borrowed.meta.pairId ? lender.deals.find((d) => d.id === borrowed.meta.pairId) : undefined;
  if (byPair) return byPair;
  return lender.deals.find((d) => d.kind === 'interbank_lend' && d.status === 'active' && d.counterpartyId === borrowerId
    && d.principal.eq(borrowed.principal) && d.maturityDay === borrowed.maturityDay);
}

/**
 * Отзыв лицензии: банк замораживается, его платежи отменяются; кредиторы по межбанковским займам получают
 * возмещение (recoveryRate от основного долга), остальное и начисленные проценты списывают в убыток.
 */
export function revokeLicense(all: BankState[], bank: BankState, ctx: GameContext, reason?: string): void {
  if (bank.status === 'revoked') return;
  const day = ctx.day;
  for (const d of bank.deals) {
    if (d.kind !== 'interbank_borrow' || d.status !== 'active' || !d.counterpartyId) continue;
    const lender = all.find((b) => b.id === d.counterpartyId);
    const lent = lender && pairedLenderDeal(lender, d, bank.id);
    if (!lender || !lent || lent.status !== 'active') continue;
    const principal = lent.principal;
    const recovery = round2(principal.times(ctx.config.recoveryRate));
    const lost = principal.minus(recovery);
    postEntry(lender, {
      day, kind: 'interbank_writeoff', memo: `Списание займа банку «${bank.name}»`, dealId: lent.id,
      lines: [
        { account: 'CASH', amount: recovery },
        { account: 'EXP_CREDIT_LOSS', amount: lost },
        { account: 'INTERBANK_ASSET', amount: principal.neg() },
      ],
    }, ctx);
    const unpaid = unpaidInterest(lent);
    if (unpaid.gt(0)) {
      postEntry(lender, {
        day, kind: 'interest_writeoff', memo: 'Списаны начисленные проценты', dealId: lent.id,
        lines: [{ account: 'EXP_CREDIT_LOSS', amount: unpaid }, { account: 'ACCRUED_RECEIVABLE', amount: unpaid.neg() }],
      }, ctx);
      lent.meta.interestWrittenOff = ((lent.meta.interestWrittenOff as typeof unpaid | undefined) ?? ZERO).plus(unpaid);
    }
    lent.status = 'defaulted';
    cancelDealFlows(lender, lent);
    touchDeal(lender, lent);
    lender.pending.newsNew.push({
      gameId: ctx.gameId, bankId: lender.id, day, kind: 'interbank_loss',
      text: `Банк «${bank.name}» лишён лицензии. Из ${formatSum(principal)} межбанковского займа вам вернули ${formatSum(recovery)}, остальное списано в убыток.`,
    });
    lender.pending.bankTouched = true;
  }
  for (const d of bank.deals) {
    cancelDealFlows(bank, d);
    touchDeal(bank, d);
  }
  bank.status = 'revoked';
  bank.revokedDay = day;
  bank.pending.bankTouched = true;
  bank.pending.newsNew.push({
    gameId: ctx.gameId, bankId: null, day, kind: 'license_revoked',
    text: `Банк «${bank.name}» лишён лицензии${reason ? `: ${reason}` : ''}. Операции банка остановлены, он выбывает из рейтинга.`,
  });
}
