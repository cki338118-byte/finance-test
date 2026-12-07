import { createHash } from 'node:crypto';
import Decimal from 'decimal.js';
import {
  bondPrice, buyBond, encumberedOf, expectedLoss, freeBondValue, govYield, maxBorrowerRate, openLoan, sellBond,
} from './assets';
import { findGaps, forecastCash, gapMessage } from './calendar';
import { extendDeal, openLiability, splitDeal } from './deals';
import { interestForDays } from './interest';
import { balanceOf, cloneBank, findDeal, postEntry, touchDeal } from './ledger';
import { D, ZERO, parseAmount, round2 } from './money';
import { computeNorms, normImpact, snapshot } from './norms';
import { fundingQuote } from './pricing';
import { msg } from './ru';
import type {
  Blocker, Day, GameContext, LoanAssessment, BankState, OperationInput, Snapshot, Warning, NormKey,
} from './types';

export interface OperationTerms {
  amount: Decimal; rate: Decimal | null; termDays: number | null; startDay: Day; maturityDay: Day | null;
  totalInterest: Decimal; interestDays: Day[]; principalDay: Day | null;
}

export interface OperationPreview {
  ok: boolean; blockers: Blocker[]; warnings: Warning[]; headline: string; terms: OperationTerms;
  flows: { day: Day; direction: 'in' | 'out'; amount: Decimal; memo: string }[];
  before: Snapshot; after: Snapshot; normImpact: ReturnType<typeof normImpact>;
  profit: { thisMonth: Decimal; untilMaturity: Decimal }; loan: LoanAssessment | null; termsHash: string;
}

interface Exec {
  terms: OperationTerms; headline: string; profit: { thisMonth: Decimal; untilMaturity: Decimal }; loan: LoanAssessment | null;
  warnings?: Warning[];
}

const copyCtx = (ctx: GameContext): GameContext => ({
  ...ctx, market: { ...ctx.market }, borrowerUsage: { ...ctx.borrowerUsage },
});

const monthEnd = (ctx: GameContext) => Math.ceil(ctx.day / ctx.config.daysInMonth) * ctx.config.daysInMonth;

/** Проценты за часть срока, попадающую в текущий игровой месяц. */
function interestThisMonth(amount: Decimal, rate: Decimal, fromDay: Day, toDay: Day, ctx: GameContext): Decimal {
  const a = Math.max(fromDay, ctx.day);
  const b = Math.min(toDay, monthEnd(ctx));
  return interestForDays(amount, rate, Math.max(0, b - a + 1));
}

const isTermInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n);

function gameBlockers(bank: BankState, ctx: GameContext): Blocker[] {
  if (ctx.status !== 'running') return [{ code: 'game_not_running', message: msg.gameNotRunning(ctx.status) }];
  if (bank.status !== 'active') return [{ code: 'bank_revoked', message: msg.bankRevoked() }];
  return [];
}

const termBlocker = (term: unknown, min: number, max: number): Blocker[] =>
  isTermInt(term) && term >= min && term <= max ? [] : [{ code: 'bad_term', message: msg.badTerm(min, max) }];

/** Проверки, не требующие пробного проведения операции. */
function staticBlockers(bank: BankState, ctx: GameContext, input: OperationInput): Blocker[] {
  const g = gameBlockers(bank, ctx);
  if (g.length) return g;
  const cfg = ctx.config;
  switch (input.type) {
    case 'raise': {
      if (!parseAmount(input.amount)) return [{ code: 'bad_amount', message: msg.badAmount() }];
      const isTerm = input.instrument !== 'current_account';
      if (isTerm) {
        const t = cfg.limits.terms[input.instrument];
        const tb = termBlocker(input.termDays, t.min, t.max);
        if (tb.length) return tb;
      }
      const q = fundingQuote(bank, ctx, input.instrument, isTerm ? (input.termDays as number) : null, !!input.fx);
      if (q.limitLeftToday && input.amount.gt(q.limitLeftToday)) return [{ code: 'daily_limit', message: msg.dailyLimit(q.limitLeftToday) }];
      return [];
    }
    case 'repo': {
      if (!parseAmount(input.amount)) return [{ code: 'bad_amount', message: msg.badAmount() }];
      const t = cfg.limits.terms.repo;
      const tb = termBlocker(input.termDays, t.min, t.max);
      if (tb.length) return tb;
      const need = round2(input.amount.div(D(1).minus(cfg.rates.repoHaircut)));
      const have = freeBondValue(bank);
      return have.lt(need) ? [{ code: 'no_collateral', message: msg.noCollateral(need, have) }] : [];
    }
    case 'capital': {
      if (!parseAmount(input.amount)) return [{ code: 'bad_amount', message: msg.badAmount() }];
      const left = capitalInjectionLeft(bank, ctx);
      return input.amount.gt(left) ? [{ code: 'capital_limit', message: msg.capitalLimit(left) }] : [];
    }
    case 'extend_deposit': {
      if (!parseAmount(input.amount)) return [{ code: 'bad_amount', message: msg.badAmount() }];
      const deal = findDeal(bank, input.dealId);
      const ok = deal && (deal.kind === 'deposit_retail' || deal.kind === 'deposit_corp') && deal.status === 'active'
        && deal.maturityDay !== null && deal.maturityDay >= ctx.day && !deal.meta.extension;
      if (!ok) return [{ code: 'not_extendable', message: msg.notExtendable() }];
      const tb = termBlocker(input.extraDays, 1, 30);
      if (tb.length) return tb;
      if (input.amount.gt(deal.principal)) return [{ code: 'bad_amount', message: msg.badAmount() }];
      return [];
    }
    case 'loan': {
      if (!parseAmount(input.amount)) return [{ code: 'bad_amount', message: msg.badAmount() }];
      if (!Decimal.isDecimal(input.rate) || input.rate.lte(0) || input.rate.gte(1)) return [{ code: 'bad_rate', message: msg.badRate() }];
      const lt = cfg.loanTypes[input.loanType];
      if (!lt) return [{ code: 'bad_loan_type', message: msg.badLoanType() }];
      const br = ctx.borrowers.find((b) => b.id === input.borrowerId);
      if (!br) return [{ code: 'unknown_borrower', message: msg.unknownBorrower() }];
      if (!br.loanTypes.includes(input.loanType)) return [{ code: 'loan_type_not_allowed', message: msg.loanTypeNotAllowed() }];
      const tb = termBlocker(input.termDays, 1, lt.maxDays);
      if (tb.length) return tb;
      if (!lt.collaterals.includes(input.collateral) || !br.collaterals.includes(input.collateral)) {
        return [{ code: 'collateral_not_allowed', message: msg.collateralNotAllowed() }];
      }
      const max = maxBorrowerRate(br, ctx);
      if (input.rate.gt(max)) return [{ code: 'rate_too_high', message: msg.rateTooHigh(max) }];
      const left = br.demandLimit.minus(ctx.borrowerUsage[br.id] ?? ZERO);
      if (input.amount.gt(left)) return [{ code: 'borrower_demand', message: msg.borrowerDemand(left.gt(0) ? left : ZERO) }];
      const cash = balanceOf(bank, 'CASH');
      if (cash.lt(input.amount)) return [{ code: 'no_cash', message: msg.needCash(input.amount, cash) }];
      return [];
    }
    case 'bond_buy': {
      if (!parseAmount(input.face)) return [{ code: 'bad_amount', message: msg.badAmount() }];
      const t = cfg.limits.terms.bond_buy;
      const tb = termBlocker(input.termDays, t.min, t.max);
      if (tb.length) return tb;
      const price = bondPrice(input.face, govYield(ctx, input.termDays), input.termDays);
      const cash = balanceOf(bank, 'CASH');
      return cash.lt(price) ? [{ code: 'no_cash', message: msg.needCash(price, cash) }] : [];
    }
    case 'bond_sell': {
      if (!parseAmount(input.face)) return [{ code: 'bad_amount', message: msg.badAmount() }];
      const lot = findDeal(bank, input.lotId);
      const free = lot && lot.kind === 'bond_holding' && lot.status === 'active' ? lot.principal.minus(encumberedOf(lot)) : ZERO;
      return input.face.gt(free) ? [{ code: 'no_bonds', message: msg.noBonds(free) }] : [];
    }
    case 'accept_offer': {
      const offer = bank.offers.find((o) => o.id === input.offerId);
      if (!offer) return [{ code: 'offer_not_found', message: msg.offerNotFound() }];
      if (offer.status !== 'open') return [{ code: 'offer_not_open', message: msg.offerNotOpen() }];
      if (ctx.day > offer.expiresDay) return [{ code: 'offer_expired', message: msg.offerExpired() }];
      return [];
    }
    default:
      return [{ code: 'unsupported_operation', message: msg.unsupported() }];
  }
}

/**
 * Отклонить предложение крупного вкладчика. Деньги и календарь не меняются; принять отклонённое предложение уже нельзя.
 * Банк при отказе не меняется.
 */
export function declineOffer(
  bank: BankState, ctx: GameContext, offerId: string,
): { ok: true } | { ok: false; blockers: Blocker[] } {
  if (ctx.status !== 'running') return { ok: false, blockers: [{ code: 'game_not_running', message: msg.gameNotRunning(ctx.status) }] };
  const offer = bank.offers.find((o) => o.id === offerId);
  if (!offer) return { ok: false, blockers: [{ code: 'offer_not_found', message: msg.offerNotFound() }] };
  if (offer.status !== 'open') return { ok: false, blockers: [{ code: 'offer_not_open', message: msg.offerNotOpen() }] };
  offer.status = 'declined';
  bank.pending.offersTouched.add(offer.id);
  return { ok: true };
}

/** Сколько ещё акционеры могут внести в капитал: лимит (доля стартового капитала) минус уже внесённое. */
export function capitalInjectionLeft(bank: BankState, ctx: GameContext): Decimal {
  const initial = balanceOf(bank, 'CAPITAL_PAID').minus(bank.capitalInjected);
  const left = round2(initial.times(ctx.config.limits.capitalInjectionShare)).minus(bank.capitalInjected);
  return left.gt(0) ? left : ZERO;
}

/** Средневзвешенная ставка по всем привлечённым деньгам банка («стоимость ваших денег»). */
export function averageFundingRate(bank: BankState): Decimal {
  let sum = ZERO;
  let weight = ZERO;
  for (const d of bank.deals) {
    if (d.side !== 'liability' || d.status !== 'active') continue;
    sum = sum.plus(d.principal.times(d.rate));
    weight = weight.plus(d.principal);
  }
  return weight.isZero() ? ZERO : sum.div(weight);
}

function assessLoan(
  bank: BankState, ctx: GameContext, input: Extract<OperationInput, { type: 'loan' }>, fundingRate: Decimal,
  schedule: LoanAssessment['schedule'],
): LoanAssessment {
  const cfg = ctx.config;
  const br = ctx.borrowers.find((b) => b.id === input.borrowerId)!;
  const expectedIncome = interestForDays(input.amount, input.rate, input.termDays);
  const fee = round2(input.amount.times(cfg.loanTypes[input.loanType].fee));
  const loss = expectedLoss(input.amount, input.termDays, br.rating, input.collateral, cfg);
  const netExpected = expectedIncome.plus(fee).minus(loss);
  const fundingCost = round2(input.amount.times(fundingRate).times(input.termDays).div(365));
  const netAfterFunding = netExpected.minus(fundingCost);
  const weak = br.rating === 'C' || br.rating === 'D';
  const reasons: string[] = [];
  let verdict: LoanAssessment['verdict'] = 'good';
  if (netExpected.lte(0)) {
    verdict = 'bad';
    reasons.push(msg.loanLossBigger(loss, expectedIncome.plus(fee)));
  } else if (netAfterFunding.lte(0) || weak) {
    verdict = 'risky';
    if (netAfterFunding.lte(0)) reasons.push(msg.loanNoMargin(fundingRate));
  }
  if (weak) reasons.push(msg.loanWeakRating(br.rating));
  if (weak && input.collateral === 'none') reasons.push(msg.loanNoCollateral(cfg.lgd.none));
  if (verdict === 'good') reasons.push(msg.loanGood(netExpected));
  return {
    expectedIncome, fee, expectedLoss: loss, reserve: loss, netExpected, fundingCost, netAfterFunding,
    maxBorrowerRate: maxBorrowerRate(br, ctx), verdict, reasons, schedule,
  };
}

/** Проводит операцию на переданном состоянии (оно уже проверено). Возвращает условия для показа. */
function execute(bank: BankState, ctx: GameContext, input: OperationInput): Exec {
  const dim = ctx.config.daysInMonth;
  switch (input.type) {
    case 'raise': {
      const isTerm = input.instrument !== 'current_account';
      const termDays = isTerm ? (input.termDays as number) : null;
      const fx = !!input.fx;
      const q = fundingQuote(bank, ctx, input.instrument, termDays, fx);
      const fxUsd = fx ? round2(input.amount.div(ctx.fxRate)) : null;
      const deal = openLiability(bank, ctx, { kind: input.instrument, amount: input.amount, rate: q.rate, termDays, fxUsd });
      const interestDays = bank.flows.filter((f) => f.dealId === deal.id && f.kind === 'interest').map((f) => f.dueDay);
      const totalInterest = interestForDays(input.amount, q.rate, termDays ?? dim);
      const untilDay = deal.maturityDay ?? ctx.totalDays;
      const terms: OperationTerms = {
        amount: input.amount, rate: q.rate, termDays, startDay: deal.startDay, maturityDay: deal.maturityDay,
        totalInterest, interestDays, principalDay: deal.maturityDay,
      };
      return {
        terms, loan: null,
        headline: isTerm
          ? msg.raiseTerm(input.amount, termDays as number, q.rate, totalInterest, deal.maturityDay as Day, interestDays, dim)
          : msg.raiseCurrent(input.amount, q.rate, totalInterest),
        profit: {
          thisMonth: interestThisMonth(input.amount, q.rate, deal.startDay, untilDay, ctx).neg(),
          untilMaturity: interestForDays(input.amount, q.rate, untilDay - deal.startDay + 1).neg(),
        },
      };
    }
    case 'repo': {
      const q = fundingQuote(bank, ctx, 'repo', input.termDays, false);
      let remaining = round2(input.amount.div(D(1).minus(ctx.config.rates.repoHaircut)));
      const need = remaining;
      const collateral: { lotId: string; face: Decimal }[] = [];
      const lots = bank.deals
        .filter((d) => d.kind === 'bond_holding' && d.status === 'active')
        .sort((a, b) => (a.maturityDay as number) - (b.maturityDay as number));
      for (const lot of lots) {
        if (remaining.lte(0)) break;
        const free = lot.principal.minus(encumberedOf(lot));
        if (free.lte(0)) continue;
        const perFace = lot.carrying.div(lot.principal);
        const face = Decimal.min(free, remaining.div(perFace).toDecimalPlaces(2, Decimal.ROUND_UP));
        collateral.push({ lotId: lot.id, face });
        lot.meta.encumbered = encumberedOf(lot).plus(face);
        touchDeal(bank, lot);
        remaining = remaining.minus(face.times(perFace));
      }
      const deal = openLiability(bank, ctx, { kind: 'repo', amount: input.amount, rate: q.rate, termDays: input.termDays, meta: { collateral } });
      const totalInterest = interestForDays(input.amount, q.rate, input.termDays);
      const terms: OperationTerms = {
        amount: input.amount, rate: q.rate, termDays: input.termDays, startDay: deal.startDay, maturityDay: deal.maturityDay,
        totalInterest, interestDays: [deal.maturityDay as Day], principalDay: deal.maturityDay,
      };
      return {
        terms, loan: null,
        headline: msg.repo(input.amount, input.termDays, q.rate, totalInterest, deal.maturityDay as Day, need, dim),
        profit: {
          thisMonth: interestThisMonth(input.amount, q.rate, deal.startDay, deal.maturityDay as Day, ctx).neg(),
          untilMaturity: totalInterest.neg(),
        },
      };
    }
    case 'capital': {
      postEntry(bank, {
        day: ctx.day, kind: 'capital_injection', memo: 'Взнос акционеров в капитал',
        lines: [{ account: 'CASH', amount: input.amount }, { account: 'CAPITAL_PAID', amount: input.amount.neg() }],
      }, ctx);
      bank.capitalInjected = bank.capitalInjected.plus(input.amount);
      bank.pending.bankTouched = true;
      return {
        terms: { amount: input.amount, rate: null, termDays: null, startDay: ctx.day, maturityDay: null, totalInterest: ZERO, interestDays: [], principalDay: null },
        headline: msg.capital(input.amount), loan: null, profit: { thisMonth: ZERO, untilMaturity: ZERO },
      };
    }
    case 'extend_deposit': {
      const deal = findDeal(bank, input.dealId)!;
      const rate = deal.rate.plus(ctx.config.rates.extensionPremium);
      const part = input.amount.eq(deal.principal) ? deal : splitDeal(bank, ctx, deal, input.amount);
      const oldMaturity = part.maturityDay as Day;
      extendDeal(bank, ctx, part, input.extraDays, rate);
      const totalInterest = interestForDays(input.amount, rate, input.extraDays);
      const newMaturity = part.maturityDay as Day;
      return {
        terms: {
          amount: input.amount, rate, termDays: input.extraDays, startDay: oldMaturity + 1, maturityDay: newMaturity, totalInterest,
          interestDays: bank.flows.filter((f) => f.dealId === part.id && f.kind === 'interest' && f.status === 'scheduled').map((f) => f.dueDay),
          principalDay: newMaturity,
        },
        headline: msg.extend(input.amount, input.extraDays, newMaturity, rate, totalInterest, dim), loan: null,
        profit: {
          thisMonth: interestThisMonth(input.amount, rate, oldMaturity + 1, newMaturity, ctx).neg(),
          untilMaturity: totalInterest.neg(),
        },
      };
    }
    case 'loan': {
      const br = ctx.borrowers.find((b) => b.id === input.borrowerId)!;
      const fundingRate = averageFundingRate(bank);
      const deal = openLoan(bank, ctx, {
        borrowerId: br.id, loanType: input.loanType, amount: input.amount, rate: input.rate, termDays: input.termDays,
        collateral: input.collateral, paymentMode: input.paymentMode, rating: br.rating,
      });
      const flows = bank.flows.filter((f) => f.dealId === deal.id && f.status === 'scheduled').sort((a, b) => a.dueDay - b.dueDay);
      const schedule = flows.map((f) => ({ day: f.dueDay, kind: f.kind as 'interest' | 'principal', amount: f.amount }));
      const loan = assessLoan(bank, ctx, input, fundingRate, schedule);
      const warnings: Warning[] = loan.verdict === 'good' ? [] : [{
        code: loan.verdict === 'bad' ? 'loan_bad' : 'loan_risky', severity: loan.verdict === 'bad' ? 'danger' : 'warn', message: loan.reasons[0],
      }];
      return {
        loan, warnings,
        terms: {
          amount: input.amount, rate: input.rate, termDays: input.termDays, startDay: deal.startDay, maturityDay: deal.maturityDay,
          totalInterest: loan.expectedIncome, interestDays: flows.filter((f) => f.kind === 'interest').map((f) => f.dueDay),
          principalDay: deal.maturityDay,
        },
        headline: msg.loan(loan.expectedIncome, loan.netExpected, deal.maturityDay as Day,
          loan.fundingCost.isZero() ? null : { rate: fundingRate, net: loan.netAfterFunding }, dim),
        profit: {
          thisMonth: interestThisMonth(input.amount, input.rate, deal.startDay, deal.maturityDay as Day, ctx).plus(loan.fee).minus(loan.expectedLoss),
          untilMaturity: loan.netExpected,
        },
      };
    }
    case 'bond_buy': {
      const y = govYield(ctx, input.termDays);
      const lot = buyBond(bank, ctx, input.face, input.termDays);
      const gain = input.face.minus(lot.carrying);
      return {
        loan: null,
        terms: {
          amount: input.face, rate: y, termDays: input.termDays, startDay: lot.startDay, maturityDay: lot.maturityDay,
          totalInterest: gain, interestDays: [], principalDay: lot.maturityDay,
        },
        headline: msg.bondBuy(input.face, lot.carrying, lot.maturityDay as Day, gain, dim),
        profit: {
          thisMonth: interestThisMonth(lot.carrying, y, lot.startDay, lot.maturityDay as Day, ctx),
          untilMaturity: gain,
        },
      };
    }
    case 'bond_sell': {
      const lot = findDeal(bank, input.lotId)!;
      const carryBefore = lot.carrying;
      const principalBefore = lot.principal;
      const { proceeds } = sellBond(bank, ctx, lot, input.face);
      const carryPart = input.face.eq(principalBefore) ? carryBefore : round2(carryBefore.times(input.face).div(principalBefore));
      return {
        loan: null,
        terms: { amount: input.face, rate: null, termDays: null, startDay: ctx.day, maturityDay: null, totalInterest: ZERO, interestDays: [], principalDay: null },
        headline: msg.bondSell(input.face, proceeds),
        profit: { thisMonth: proceeds.minus(carryPart), untilMaturity: proceeds.minus(input.face) },
      };
    }
    case 'accept_offer': {
      const offer = bank.offers.find((o) => o.id === input.offerId)!;
      const deal = openLiability(bank, ctx, { kind: offer.kind, amount: offer.amount, rate: offer.rate, termDays: offer.termDays });
      offer.status = 'accepted';
      bank.pending.offersTouched.add(offer.id);
      const interestDays = bank.flows.filter((f) => f.dealId === deal.id && f.kind === 'interest').map((f) => f.dueDay);
      const totalInterest = interestForDays(offer.amount, offer.rate, offer.termDays);
      return {
        loan: null,
        terms: {
          amount: offer.amount, rate: offer.rate, termDays: offer.termDays, startDay: deal.startDay, maturityDay: deal.maturityDay,
          totalInterest, interestDays, principalDay: deal.maturityDay,
        },
        headline: msg.raiseTerm(offer.amount, offer.termDays, offer.rate, totalInterest, deal.maturityDay as Day, interestDays, dim),
        profit: {
          thisMonth: interestThisMonth(offer.amount, offer.rate, deal.startDay, deal.maturityDay as Day, ctx).neg(),
          untilMaturity: totalInterest.neg(),
        },
      };
    }
    default:
      throw new Error('Неподдерживаемая операция');
  }
}

interface Analysis {
  blockers: Blocker[]; after: BankState | null; exec: Exec | null; before: Snapshot;
  warnings: Warning[]; impact: ReturnType<typeof normImpact>; afterSnap: Snapshot | null;
}

const emptyTerms = (): OperationTerms => ({
  amount: ZERO, rate: null, termDays: null, startDay: 0, maturityDay: null, totalInterest: ZERO, interestDays: [], principalDay: null,
});

function analyze(bank: BankState, ctx: GameContext, input: OperationInput): Analysis {
  const before = snapshot(bank, ctx);
  const fail = (blockers: Blocker[]): Analysis => ({ blockers, after: null, exec: null, before, warnings: [], impact: [], afterSnap: null });
  const stat = staticBlockers(bank, ctx, input);
  if (stat.length) return fail(stat);

  const sim = cloneBank(bank);
  const simCtx = copyCtx(ctx);
  const exec = execute(sim, simCtx, input);
  if (balanceOf(sim, 'CASH').lt(0)) return fail([{ code: 'no_cash', message: msg.noCash() }]);

  const afterSnap = snapshot(sim, simCtx);
  const impact = normImpact(before.norms, afterSnap.norms, ctx.config);
  const blockers: Blocker[] = [];
  const warnings: Warning[] = [...(exec.warnings ?? [])];
  for (const imp of impact) {
    if (!imp.newViolation) continue;
    const n = afterSnap.norms.find((x) => x.key === imp.key)!;
    if (n.mode === 'forbid') blockers.push({ code: 'norm_forbidden', message: msg.normForbidden(n.label) });
    else warnings.push({ code: `norm_${imp.key as NormKey}`, severity: 'danger', message: msg.normWarning(n.label, n.direction, n.value, imp.finePerDay) });
  }
  const gapsBefore = findGaps(forecastCash(bank, ctx, ctx.day, ctx.totalDays));
  const gapsAfter = findGaps(forecastCash(sim, simCtx, ctx.day, ctx.totalDays));
  const maxOf = (gs: ReturnType<typeof findGaps>) => gs.reduce((m, g) => (g.maxShortfall.gt(m) ? g.maxShortfall : m), ZERO);
  if (gapsAfter.length && maxOf(gapsAfter).gt(maxOf(gapsBefore))) {
    const worst = gapsAfter.reduce((a, g) => (g.maxShortfall.gt(a.maxShortfall) ? g : a));
    warnings.push({ code: 'gap_created', severity: 'danger', message: msg.gapWarning(gapMessage(worst, ctx)) });
  }
  return { blockers, after: sim, exec, before, warnings, impact, afterSnap };
}

function hashOf(exec: Exec, flows: OperationPreview['flows'], input: OperationInput): string {
  const t = exec.terms;
  return createHash('sha256').update(JSON.stringify({
    type: input.type, amount: t.amount.toFixed(2), rate: t.rate ? t.rate.toFixed(8) : null, termDays: t.termDays,
    startDay: t.startDay, maturityDay: t.maturityDay, flows: flows.map((f) => [f.day, f.direction, f.amount.toFixed(2)]),
  })).digest('hex');
}

function toPreview(bank: BankState, a: Analysis, input: OperationInput): OperationPreview {
  if (!a.exec || !a.after || !a.afterSnap) {
    return {
      ok: false, blockers: a.blockers, warnings: [], headline: '', terms: emptyTerms(), flows: [], before: a.before, after: a.before,
      normImpact: [], profit: { thisMonth: ZERO, untilMaturity: ZERO }, loan: null, termsHash: '',
    };
  }
  const known = new Set(bank.pending.flowsNew.map((f) => f.id));
  const flows = a.after.pending.flowsNew
    .filter((f) => f.status === 'scheduled' && !known.has(f.id))
    .map((f) => ({ day: f.dueDay, direction: f.direction, amount: f.amount, memo: f.memo }))
    .sort((x, y) => x.day - y.day || x.direction.localeCompare(y.direction));
  return {
    ok: a.blockers.length === 0, blockers: a.blockers, warnings: a.warnings, headline: a.exec.headline, terms: a.exec.terms, flows,
    before: a.before, after: a.afterSnap, normImpact: a.impact, profit: a.exec.profit, loan: a.exec.loan,
    termsHash: a.blockers.length ? '' : hashOf(a.exec, flows, input),
  };
}

/** Проверка операции без изменений: список причин, по которым её нельзя провести. */
export function validateOperation(bank: BankState, ctx: GameContext, input: OperationInput): Blocker[] {
  return analyze(bank, ctx, input).blockers;
}

/** Предпросмотр: что получится, во что обойдётся и как изменятся нормативы. Исходный банк не меняется. */
export function previewOperation(bank: BankState, ctx: GameContext, input: OperationInput): OperationPreview {
  return toPreview(bank, analyze(bank, ctx, input), input);
}

/**
 * Проведение операции тем же кодом, что и предпросмотр. При ok:false банк не меняется.
 * Если передан expectedHash и условия с момента просмотра изменились — отказ terms_changed.
 */
export function applyOperation(
  bank: BankState,
  ctx: GameContext,
  input: OperationInput,
  opts: { expectedHash?: string } = {},
): { ok: true; preview: OperationPreview } | { ok: false; blockers: Blocker[] } {
  const a = analyze(bank, ctx, input);
  if (a.blockers.length) return { ok: false, blockers: a.blockers };
  const preview = toPreview(bank, a, input);
  if (opts.expectedHash && opts.expectedHash !== preview.termsHash) {
    return { ok: false, blockers: [{ code: 'terms_changed', message: msg.termsChanged() }] };
  }
  execute(bank, ctx, input);
  return { ok: true, preview };
}
