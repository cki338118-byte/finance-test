import type Decimal from 'decimal.js';
import { encumberedOf, freeCarrying, bondPrice, govYield } from './assets';
import { findGaps, forecastCash, type CashGap } from './calendar';
import { D, ZERO, round2 } from './money';
import { interestForDays } from './interest';
import { projectProfit } from './pnl';
import type { BankState, Day, Deal, GameContext, OperationInput } from './types';

export interface GapOption {
  kind: 'interbank' | 'repo' | 'sell_bonds' | 'extend_deposit' | 'cut_lending';
  title: string; available: boolean; unavailableReason?: string;
  /** Во сколько обойдётся вариант (потеря прибыли). */
  cost: Decimal; rate: Decimal | null; termDays: number; amount: Decimal;
  /** true, если ставка — ориентир рынка, а не живая заявка. */
  approximate: boolean;
  /** Можно ли выполнить кнопкой (совет «придержать деньги» — нет). */
  executable: boolean;
  /** Готовые параметры обычной операции (для межбанка — null, см. marketRequest). */
  input: OperationInput | null;
  marketRequest?: { amount: Decimal; termDays: number; rate: Decimal };
  /** В какой игровой день вариант нужно провести. */
  executeOnDay: Day;
  profitAfter: Decimal; cheapest: boolean;
}

export interface GapSolution { need: Decimal; borrowDays: number; repayDay: Day | null; options: GapOption[] }

const maxD = (a: Decimal, b: Decimal) => (a.gt(b) ? a : b);

/** Средняя чистая доходность выданных кредитов в год (ставка минус ожидаемые потери в годовом выражении). */
function loanNetYield(bank: BankState, ctx: GameContext): Decimal {
  const loans = bank.deals.filter((d) => d.kind === 'loan' && d.status === 'active');
  const principal = loans.reduce((s, d) => s.plus(d.principal), ZERO);
  if (principal.isZero()) return ctx.config.rates.interbankRef;
  const income = loans.reduce((s, d) => s.plus(d.principal.times(d.rate)), ZERO).div(principal);
  const lossRate = loans.reduce((s, d) => {
    const term = (d.maturityDay as Day) - d.startDay + 1;
    const prov = (d.meta.provision as Decimal | undefined) ?? ZERO;
    return s.plus(prov.div(d.principal).times(365).div(term).times(d.principal));
  }, ZERO).div(principal);
  return income.minus(lossRate);
}

export function solveGap(
  bank: BankState,
  ctx: GameContext,
  gap: CashGap,
  quotes: { interbankBestRate: Decimal | null },
): GapSolution {
  const cfg = ctx.config;
  const G = gap.startDay;
  const horizon = ctx.totalDays + cfg.daysInMonth;
  const fc = forecastCash(bank, ctx, ctx.day, horizon);
  const closing = (d: Day): Decimal => fc.find((x) => x.day === d)?.closing ?? ZERO;
  const ibRate = quotes.interbankBestRate ?? cfg.rates.interbankRef.plus(ctx.market.baseShift).plus(cfg.rates.interbankSpread);

  // Находим день возврата R: первый день после G, когда поступления покрывают заём и его проценты.
  let repayDay: Day | null = null;
  let need = ZERO;
  for (let d = G; d <= horizon; d++) {
    if (d > G && closing(d).gte(interestForDays(need, ibRate, d - G + 1))) {
      repayDay = d;
      break;
    }
    need = maxD(need, closing(d).neg());
  }
  const borrowDays = repayDay === null ? cfg.limits.terms.interbank.max : repayDay - G + 1;
  const base = projectProfit(bank, ctx, ctx.totalDays);
  const cost = (rate: Decimal, days: number) => round2(need.times(rate).times(days).div(365));
  const options: GapOption[] = [];
  const push = (o: Omit<GapOption, 'profitAfter' | 'cheapest' | 'executeOnDay' | 'amount'>) =>
    options.push({ ...o, amount: need, executeOnDay: G, profitAfter: base.minus(o.cost), cheapest: false });

  // 1. Межбанковский кредит
  const ibDays = Math.min(borrowDays, cfg.limits.terms.interbank.max);
  push({
    kind: 'interbank', title: 'Привлечь межбанковский кредит', available: true, cost: cost(ibRate, ibDays), rate: ibRate,
    termDays: ibDays, approximate: quotes.interbankBestRate === null, executable: true, input: null,
    marketRequest: { amount: need, termDays: ibDays, rate: ibRate },
  });

  // 2. РЕПО под облигации
  const repoRate = cfg.rates.repo.plus(ctx.market.baseShift);
  const repoDays = Math.min(borrowDays, cfg.limits.terms.repo.max);
  const lots = bank.deals.filter((d) => d.kind === 'bond_holding' && d.status === 'active');
  const freeValue = lots.reduce((s, d) => s.plus(freeCarrying(d)), ZERO);
  const needCollateral = round2(need.div(D(1).minus(cfg.rates.repoHaircut)));
  const repoOk = freeValue.gte(needCollateral);
  push({
    kind: 'repo', title: 'Провести РЕПО под облигации', available: repoOk,
    unavailableReason: repoOk ? undefined : lots.length === 0 ? 'У банка нет облигаций для залога.' : 'Свободных облигаций не хватает для такого залога.',
    cost: cost(repoRate, repoDays), rate: repoRate, termDays: repoDays, approximate: false, executable: true,
    input: { type: 'repo', amount: need, termDays: repoDays },
  });

  // 3. Продать облигации
  const spread = cfg.rates.bondSellSpread;
  const bigLot = lots.reduce<Deal | null>((m, d) => (!m || freeCarrying(d).gt(freeCarrying(m)) ? d : m), null);
  const needValue = round2(need.div(D(1).minus(spread)));
  const sellOk = bigLot !== null && freeCarrying(bigLot).gte(needValue);
  let sellInput: OperationInput | null = null;
  let yieldRate = govYield(ctx, 60);
  if (bigLot && sellOk) {
    const rem = (bigLot.maturityDay as Day) - G + 1;
    yieldRate = govYield(ctx, rem);
    const perFace = bondPrice(bigLot.principal, yieldRate, rem).div(bigLot.principal);
    const face = D(needValue.div(perFace).toDecimalPlaces(2, 0)); // округляем вверх
    sellInput = { type: 'bond_sell', lotId: bigLot.id, face: face.gt(bigLot.principal.minus(encumberedOf(bigLot))) ? bigLot.principal.minus(encumberedOf(bigLot)) : face };
  }
  push({
    kind: 'sell_bonds', title: 'Продать облигации', available: sellOk,
    unavailableReason: sellOk ? undefined : lots.length === 0 ? 'У банка нет облигаций для продажи.' : 'Одного пакета свободных облигаций не хватает — продавать пришлось бы несколько.',
    cost: round2(need.times(spread)).plus(round2(need.times(yieldRate).times(borrowDays).div(365))),
    rate: null, termDays: borrowDays, approximate: false, executable: true, input: sellInput,
  });

  // 4. Продлить депозит, который возвращается в день разрыва
  const dueDeposit = bank.flows
    .filter((f) => f.status === 'scheduled' && f.kind === 'principal' && f.direction === 'out' && f.dueDay === G && f.dealId)
    .map((f) => bank.deals.find((d) => d.id === f.dealId)!)
    .filter((d) => d && (d.kind === 'deposit_retail' || d.kind === 'deposit_corp') && d.status === 'active' && !d.meta.extension)
    .reduce<Deal | null>((m, d) => (!m || d.principal.gt(m.principal) ? d : m), null);
  const extDays = repayDay === null ? 30 : repayDay - G; // продление оплачивает только дни после возврата: G+1…R
  const extRate = dueDeposit ? dueDeposit.rate.plus(cfg.rates.extensionPremium) : cfg.rates.extensionPremium;
  const extOk = !!dueDeposit && dueDeposit.principal.gte(need);
  push({
    kind: 'extend_deposit', title: 'Договориться о продлении депозита', available: extOk,
    unavailableReason: extOk ? undefined : !dueDeposit ? 'Нехватка вызвана не возвратом депозита — продлевать нечего.' : 'Сумма депозита меньше нехватки.',
    cost: cost(extRate, extDays), rate: extRate, termDays: extDays, approximate: false, executable: true,
    input: dueDeposit ? { type: 'extend_deposit', dealId: dueDeposit.id, extraDays: extDays, amount: need } : null,
  });

  // 5. Придержать деньги: не выдавать новые кредиты (совет, не операция)
  const daysAhead = Math.max(G - ctx.day, 0);
  const lendOk = daysAhead > 0;
  push({
    kind: 'cut_lending', title: 'Не выдавать новые кредиты (придержать деньги)', available: lendOk,
    unavailableReason: lendOk ? undefined : 'Разрыв уже сегодня — придерживать деньги поздно.',
    cost: round2(need.times(loanNetYield(bank, ctx)).times(daysAhead).div(365)), rate: null, termDays: daysAhead, approximate: true,
    executable: false, input: null,
  });

  const best = options.filter((o) => o.available && o.executable).reduce<GapOption | null>((m, o) => (!m || o.cost.lt(m.cost) ? o : m), null);
  if (best) best.cheapest = true;
  return { need, borrowDays, repayDay, options };
}

/** Варианты решения для всех будущих разрывов банка. Пусто, если разрывов нет. */
export function solveAllGaps(
  bank: BankState,
  ctx: GameContext,
  quotes: { interbankBestRate: Decimal | null },
): { gap: CashGap; solution: GapSolution }[] {
  return findGaps(forecastCash(bank, ctx, ctx.day, ctx.totalDays)).map((gap) => ({ gap, solution: solveGap(bank, ctx, gap, quotes) }));
}
