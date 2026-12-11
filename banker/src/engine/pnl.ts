import type Decimal from 'decimal.js';
import { bondPrice, govYield } from './assets';
import { projectedAccrual, unpaidInterest } from './deals';
import { balanceOf, balanceSheet, profitBetween } from './ledger';
import { ZERO, round2 } from './money';
import { capitalOf, computeNorms } from './norms';
import type { BankState, Day, Deal, DealKind, GameContext } from './types';

/**
 * Прогноз прибыли к концу дня `untilDay`, если ничего не менять: уже заработанное + проценты по действующим
 * сделкам + переоценка облигаций + возврат резервов погашенных кредитов − расходы на содержание банка.
 */
export function projectProfit(bank: BankState, ctx: GameContext, untilDay: Day): Decimal {
  const bs = balanceSheet(bank);
  let profit = bs.profit;
  for (const d of bank.deals) {
    if (d.status !== 'active') continue;
    if (d.kind === 'bond_holding') {
      const rem = Math.max((d.maturityDay as Day) - untilDay, 0);
      profit = profit.plus(bondPrice(d.principal, govYield(ctx, rem), rem).minus(d.carrying));
      continue;
    }
    const delta = projectedAccrual(d, untilDay).minus(d.accrued);
    profit = d.side === 'asset' ? profit.plus(delta) : profit.minus(delta);
    if (d.kind === 'loan' && d.maturityDay !== null && d.maturityDay <= untilDay) {
      profit = profit.plus((d.meta.provision as Decimal | undefined) ?? ZERO);
    }
  }
  const days = Math.max(0, untilDay - ctx.day + 1);
  return profit.minus(round2(bs.assets.times(ctx.config.opexAnnualRate).times(days).div(365)));
}

/** Строка отчёта «Сколько я зарабатываю»: деньги уже получены / начислено, но не получено / ожидается. */
export interface EarningLine { key: string; label: string; received: Decimal; accruedUnpaid: Decimal; expected: Decimal }

export interface EarningsReport {
  income: EarningLine[]; expenses: EarningLine[];
  grossInterestProfit: Decimal; netInterestProfit: Decimal; netProfit: Decimal; monthProfit: Decimal; todayProfit: Decimal;
  /** Годовые показатели; null, если данных пока мало (первый день, нет капитала или активов). */
  roa: Decimal | null; roe: Decimal | null; nim: Decimal | null;
  traffic: 'green' | 'yellow' | 'red';
}

const sumBy = (deals: Deal[], f: (d: Deal) => Decimal): Decimal => deals.reduce((s, d) => s.plus(f(d)), ZERO);

function interestLine(bank: BankState, ctx: GameContext, key: string, label: string, kinds: DealKind[]): EarningLine {
  const deals = bank.deals.filter((d) => kinds.includes(d.kind));
  return {
    key, label,
    received: sumBy(deals, (d) => d.paid),
    accruedUnpaid: sumBy(deals, unpaidInterest),
    expected: sumBy(deals.filter((d) => d.status === 'active'), (d) => projectedAccrual(d, d.maturityDay ?? ctx.totalDays).minus(d.accrued)),
  };
}

export function earningsReport(bank: BankState, ctx: GameContext): EarningsReport {
  const bs = balanceSheet(bank);
  const acc = (a: Parameters<typeof balanceOf>[1]) => balanceOf(bank, a);
  const line = (key: string, label: string, received: Decimal, accruedUnpaid: Decimal, expected = ZERO): EarningLine =>
    ({ key, label, received, accruedUnpaid, expected });

  // Доходы от облигаций: деньгами получено только при продаже/погашении, остальное — переоценка и дисконт
  const realizedBonds = bank.entries
    .filter((e) => e.kind === 'sell_bond' || e.kind === 'bond_maturity')
    .reduce((sum, e) => sum.minus(e.lines.filter((l) => l.account === 'INC_BOND').reduce((x, l) => x.plus(l.amount), ZERO)), ZERO);
  const bondLots = bank.deals.filter((d) => d.kind === 'bond_holding' && d.status === 'active');

  const income: EarningLine[] = [
    interestLine(bank, ctx, 'loan_interest', 'Проценты по кредитам', ['loan']),
    line('bond_income', 'Доходы от облигаций', realizedBonds, acc('INC_BOND').minus(realizedBonds), sumBy(bondLots, (d) => d.principal.minus(d.carrying))),
    interestLine(bank, ctx, 'interbank_income', 'Проценты по межбанковским размещениям', ['interbank_lend']),
    line('fees', 'Комиссии', acc('INC_FEES'), ZERO),
    line('fx', 'Валютная переоценка', ZERO, acc('FX_RESULT')),
  ];
  const expenses: EarningLine[] = [
    interestLine(bank, ctx, 'deposit_interest', 'Проценты по депозитам и счетам', ['deposit_retail', 'deposit_corp', 'current_account']),
    interestLine(bank, ctx, 'interbank_interest', 'Проценты по межбанковским кредитам', ['interbank_borrow']),
    interestLine(bank, ctx, 'bond_interest', 'Проценты по облигациям банка', ['bond_issue']),
    interestLine(bank, ctx, 'repo_cost', 'Расходы на РЕПО', ['repo']),
    interestLine(bank, ctx, 'emergency_cost', 'Аварийный кредит регулятора', ['emergency']),
    line('opex', 'Операционные расходы', acc('EXP_OPEX').minus(acc('OPEX_PAYABLE')), acc('OPEX_PAYABLE')),
    line('credit_losses', 'Кредитные потери', ZERO, acc('EXP_CREDIT_LOSS')),
    line('fines', 'Штрафы', acc('EXP_FINES'), ZERO),
  ];

  const gross = acc('INC_LOAN_INTEREST').plus(acc('INC_INTERBANK')).plus(acc('INC_BOND'));
  const interestCost = acc('EXP_DEPOSIT_INTEREST').plus(acc('EXP_INTERBANK_INTEREST')).plus(acc('EXP_BOND_INTEREST'))
    .plus(acc('EXP_REPO')).plus(acc('EXP_EMERGENCY'));
  const net = gross.minus(interestCost);
  const dim = ctx.config.daysInMonth;
  const monthStart = Math.floor((ctx.day - 1) / dim) * dim + 1;
  const monthProfit = profitBetween(bank, monthStart, ctx.day);

  const elapsed = bank.lastClosedDay;
  const annual = (x: Decimal) => x.times(365).div(elapsed);
  const capital = capitalOf(bank);
  const earning = sumBy(bank.deals.filter((d) => d.status === 'active' && (d.kind === 'loan' || d.kind === 'interbank_lend')), (d) => d.principal)
    .plus(sumBy(bondLots, (d) => d.carrying));
  const roa = elapsed > 0 && bs.assets.gt(0) ? annual(bs.profit).div(bs.assets) : null;
  const roe = elapsed > 0 && capital.gt(0) ? annual(bs.profit).div(capital) : null;
  const nim = elapsed > 0 && earning.gt(0) ? annual(net).div(earning) : null;
  const violated = computeNorms(bank, ctx).some((n) => !n.ok);
  const traffic = bs.profit.lt(0) ? 'red' : monthProfit.lt(0) || violated ? 'yellow' : 'green';

  return {
    income, expenses, grossInterestProfit: gross, netInterestProfit: net, netProfit: bs.profit, monthProfit,
    todayProfit: profitBetween(bank, ctx.day, ctx.day), roa, roe, nim, traffic,
  };
}
