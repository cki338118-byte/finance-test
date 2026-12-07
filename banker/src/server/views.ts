import type Decimal from 'decimal.js';
import { dayLabel, formatPercent, formatSum, plural } from '../lib/format';
import type {
  InstrumentsResponse, InstrumentView, LoanOptionsResponse, MarketOrderView, MarketResponse, OfferView, OverviewResponse,
} from '../lib/api-types';
import { encumberedOf, freeBondFace, freeBondValue, govYield, maxBorrowerRate } from '../engine/assets';
import { forecastCash, gapMessage } from '../engine/calendar';
import { dashboard } from '../engine/dashboard';
import { interestForDays } from '../engine/interest';
import { balanceOf } from '../engine/ledger';
import type { MarketOrder } from '../engine/market';
import { D, ZERO, round2 } from '../engine/money';
import { averageFundingRate, capitalInjectionLeft } from '../engine/operations';
import { solveAllGaps } from '../engine/options';
import { fundingQuote } from '../engine/pricing';
import type { BankState, GameContext } from '../engine/types';

/** Представления для экранов игрока: чистые функции над состоянием банка и игры, без обращения к базе. */

export const m = (d: Decimal): string => d.toFixed(2);
export const r = (d: Decimal): string => d.toFixed(8).replace(/0+$/, '').replace(/\.$/, '') || '0';
const days = (n: number) => `${n} ${plural(n, 'день', 'дня', 'дней')}`;

export const COLLATERAL_LABELS: Record<string, { label: string; hint: string }> = {
  none: { label: 'Без залога', hint: 'Если заёмщик не вернёт деньги, банк потеряет большую часть суммы.' },
  equipment: { label: 'Оборудование', hint: 'Залог — станки и техника заёмщика. Потери при невозврате меньше.' },
  real_estate: { label: 'Недвижимость', hint: 'Залог — здания или квартиры. Самый понятный и надёжный залог после денег.' },
  guarantee: { label: 'Гарантия (поручительство)', hint: 'За заёмщика отвечает другая компания или человек.' },
  cash: { label: 'Деньги на депозите', hint: 'Заёмщик оставляет у вас деньги в залог — потерь почти не бывает.' },
};

const RATING_WORD: Record<string, string> = { A: 'надёжный', B: 'скорее надёжный', C: 'рискованный', D: 'очень рискованный' };

// ---------------------------------------------------------------- главная

function openOffers(bank: BankState, ctx: GameContext): OfferView[] {
  return bank.offers
    .filter((o) => o.status === 'open' && ctx.day <= o.expiresDay)
    .map((o) => ({
      id: o.id, kind: o.kind, amount: m(o.amount), termDays: o.termDays, rate: r(o.rate), expiresDay: o.expiresDay,
      expiresLabel: dayLabel(o.expiresDay, ctx.config.daysInMonth),
      text: `Крупный вкладчик готов внести ${formatSum(o.amount)} на ${days(o.termDays)} под ${formatPercent(o.rate)} годовых. `
        + `Предложение действует до ${dayLabel(o.expiresDay, ctx.config.daysInMonth)}.`,
    }));
}

/** Главная страница банка: показатели, три ответа, предупреждения, ближайшие платежи, решения по разрывам. */
export function buildOverview(bank: BankState, ctx: GameContext): OverviewResponse {
  const d = dashboard(bank, ctx);
  const dim = ctx.config.daysInMonth;
  const gaps = solveAllGaps(bank, ctx, { interbankBestRate: null });
  return {
    kpis: d.kpis.map((k) => ({
      key: k.key, label: k.label, status: k.status, help: k.help,
      unit: k.key === 'violations' ? 'count' as const : 'money' as const,
      value: k.key === 'violations' ? k.value.toFixed(0) : m(k.value),
    })),
    threeAnswers: d.threeAnswers,
    alerts: d.alerts,
    // ближайшие шесть платежей в пределах месяца (а не только недели): иначе в первые дни список был бы пуст
    upcoming: forecastCash(bank, ctx, ctx.day, ctx.day + dim - 1)
      .flatMap((x) => [...x.inflows, ...x.outflows])
      .slice(0, 6)
      .map((f) => ({ day: f.dueDay, dayLabel: dayLabel(f.dueDay, dim), direction: f.direction, amount: m(f.amount), memo: f.memo })),
    gapAdvice: gaps.map(({ gap, solution }) => {
      const best = solution.options.find((o) => o.cheapest);
      return {
        startDay: gap.startDay, message: gapMessage(gap, ctx),
        cheapest: best ? { kind: best.kind, title: best.title, cost: m(best.cost) } : null,
      };
    }),
    offers: openOffers(bank, ctx),
  };
}

// ---------------------------------------------------------------- привлечь деньги

const SAMPLE_TERMS = [7, 14, 21, 30, 45, 60];

export function buildInstruments(bank: BankState, ctx: GameContext): InstrumentsResponse {
  const cfg = ctx.config;
  const t = cfg.limits.terms;
  const quote = (key: string, term: number | null, fx = false) => fundingQuote(bank, ctx, key, term, fx);
  const byTerm = (key: 'deposit_retail' | 'deposit_corp' | 'bond_issue') =>
    SAMPLE_TERMS.filter((x) => x >= t[key].min && x <= t[key].max).map((days) => ({ days, rate: r(quote(key, days).rate) }));

  const freeValue = freeBondValue(bank);
  const repoMax = round2(freeValue.times(D(1).minus(cfg.rates.repoHaircut)));
  const repoOk = repoMax.gte(cfg.limits.minLot);
  const capLeft = capitalInjectionLeft(bank, ctx);

  const deposit = (key: 'deposit_retail' | 'deposit_corp', title: string, blurb: string): InstrumentView => ({
    key, title, blurb, termMin: t[key].min, termMax: t[key].max, rate: null, rateByTerm: byTerm(key),
    fxRate: r(quote(key, 30, true).rate), fxAvailable: true, limitLeft: quote(key, 30).limitLeftToday ? m(quote(key, 30).limitLeftToday!) : null,
    available: true,
  });

  const instruments: InstrumentView[] = [
    deposit('deposit_retail', 'Депозиты населения', 'Люди приносят деньги в банк на срок. Банк платит им проценты и возвращает деньги в конце срока.'),
    deposit('deposit_corp', 'Депозиты предприятий', 'Компании размещают в банке свои деньги. Суммы больше, ставки чуть ниже, чем у населения.'),
    {
      key: 'current_account', title: 'Текущие счета', blurb: 'Деньги клиентов «до востребования»: срока нет, процент низкий, но клиенты могут забрать их в любой момент — держите запас.',
      termMin: null, termMax: null, rate: r(quote('current_account', null).rate), fxAvailable: false,
      limitLeft: m(quote('current_account', null).limitLeftToday ?? ZERO), available: true,
    },
    {
      key: 'interbank', title: 'Межбанковский кредит', blurb: 'Взять деньги в долг у другого банка. Условия и ставки согласуются на общей площадке.',
      termMin: t.interbank.min, termMax: t.interbank.max, rate: null, fxAvailable: false, limitLeft: null, available: true, link: '/bank/market',
    },
    {
      key: 'bond_issue', title: 'Выпуск облигаций', blurb: 'Банк выпускает свои «долговые расписки» и продаёт их инвесторам на срок. Подходит для крупных сумм.',
      termMin: t.bond_issue.min, termMax: t.bond_issue.max, rate: null, rateByTerm: byTerm('bond_issue'), fxAvailable: false,
      limitLeft: m(quote('bond_issue', 30).limitLeftToday ?? ZERO), available: true,
    },
    {
      key: 'repo', title: 'РЕПО', blurb: 'Банк на время отдаёт под залог свои облигации и получает деньги. В конце срока возвращает деньги с процентами и забирает облигации обратно.',
      termMin: t.repo.min, termMax: t.repo.max, rate: r(quote('repo', 7).rate), fxAvailable: false, limitLeft: null,
      available: repoOk, unavailableReason: repoOk ? undefined : 'У банка нет свободных облигаций для залога.', maxAmount: m(repoMax.gt(0) ? repoMax : ZERO),
    },
    {
      key: 'capital', title: 'Дополнительный капитал акционеров', blurb: 'Владельцы банка вносят свои деньги. Проценты платить не нужно, банк становится прочнее, но такие деньги прибылью не считаются.',
      termMin: null, termMax: null, rate: null, fxAvailable: false, limitLeft: m(capLeft), maxAmount: m(capLeft),
      available: capLeft.gt(0), unavailableReason: capLeft.gt(0) ? undefined : 'Лимит взносов акционеров исчерпан.',
    },
  ];
  return {
    instruments, offers: openOffers(bank, ctx),
    reserveRates: { uzs: r(cfg.reserveRates.uzs), fx: r(cfg.reserveRates.fx) },
    fxRate: ctx.fxRate.toString(),
  };
}

// ---------------------------------------------------------------- выдать кредит

const BOND_TERMS = [7, 14, 30, 45, 60, 90];

export function buildLoanOptions(bank: BankState, ctx: GameContext): LoanOptionsResponse {
  const cfg = ctx.config;
  const dim = cfg.daysInMonth;
  const exposure = new Map<string, Decimal>();
  for (const d of bank.deals) {
    if (d.kind === 'loan' && d.status === 'active' && d.counterpartyId) exposure.set(d.counterpartyId, (exposure.get(d.counterpartyId) ?? ZERO).plus(d.principal));
  }
  const hasLiabilities = bank.deals.some((d) => d.side === 'liability' && d.status === 'active');
  const bt = cfg.limits.terms.bond_buy;
  return {
    loanTypes: Object.entries(cfg.loanTypes).map(([key, v]) => ({ key, label: v.label, maxDays: v.maxDays, fee: r(v.fee), collaterals: v.collaterals })),
    collaterals: Object.entries(COLLATERAL_LABELS).map(([key, v]) => ({ key, ...v })),
    borrowers: ctx.borrowers.map((b) => {
      const left = b.demandLimit.minus(ctx.borrowerUsage[b.id] ?? ZERO);
      return {
        id: b.id, name: b.name, sector: b.sector, rating: b.rating, ratingWord: RATING_WORD[b.rating],
        maxRate: r(maxBorrowerRate(b, ctx)), demandLeft: m(left.gt(0) ? left : ZERO), exposure: m(exposure.get(b.id) ?? ZERO),
        loanTypes: b.loanTypes, collaterals: b.collaterals,
      };
    }),
    fundingRate: hasLiabilities ? r(averageFundingRate(bank)) : null,
    cash: m(balanceOf(bank, 'CASH')),
    bonds: {
      yieldByTerm: BOND_TERMS.filter((x) => x >= bt.min && x <= bt.max).map((days) => ({ days, yield: r(govYield(ctx, days)) })),
      lots: bank.deals
        .filter((d) => d.kind === 'bond_holding' && d.status === 'active')
        .map((d) => ({
          id: d.id, face: m(d.principal), free: m(d.principal.minus(encumberedOf(d))), maturityDay: d.maturityDay as number,
          maturityLabel: dayLabel(d.maturityDay as number, dim), carrying: m(d.carrying),
        })),
      freeFace: m(freeBondFace(bank)),
      buyTerms: { min: bt.min, max: bt.max },
    },
  };
}

// ---------------------------------------------------------------- межбанковский рынок

type BoardOrder = MarketOrder & { bankName: string; reliability: 'green' | 'yellow' | 'red' };

function orderView(o: BoardOrder, mine: boolean, ctx: GameContext): MarketOrderView {
  const dim = ctx.config.daysInMonth;
  const maturityDay = ctx.day + o.termDays - 1;
  const interest = interestForDays(o.remaining, o.rate, o.termDays);
  const base = `на ${days(o.termDays)} под ${formatPercent(o.rate)} годовых`;
  let explain: string;
  if (mine) {
    explain = o.side === 'offer'
      ? `Вы предлагаете в долг ${formatSum(o.remaining)} ${base}. Если заявку примут, вам вернут деньги и проценты (${formatSum(interest)}) ${dayLabel(maturityDay, dim)}.`
      : `Вы просите в долг ${formatSum(o.remaining)} ${base}. Если заявку примут, вам нужно будет вернуть деньги и проценты (${formatSum(interest)}) ${dayLabel(maturityDay, dim)}.`;
  } else {
    explain = o.side === 'offer'
      ? `Вы получите ${formatSum(o.remaining)} ${base}. Проценты — ${formatSum(interest)}. Вернуть деньги и проценты нужно ${dayLabel(maturityDay, dim)}.`
      : `Вы дадите в долг ${formatSum(o.remaining)} ${base}. Проценты вам заплатят — ${formatSum(interest)}. Деньги вернутся ${dayLabel(maturityDay, dim)}.`;
  }
  return {
    id: o.id, bankName: o.bankName, reliability: o.reliability, side: o.side,
    sideText: o.side === 'offer' ? 'Даёт в долг' : 'Просит в долг',
    amount: m(o.amount), remaining: m(o.remaining), rate: r(o.rate), termDays: o.termDays, maturityDay, interest: m(interest), explain, mine,
  };
}

/** Доска межбанковского рынка: заявки других банков с пояснением «что вы получите и когда вернуть», свои — отдельно. */
export function buildMarket(orders: BoardOrder[], bank: BankState, ctx: GameContext): MarketResponse {
  const open = orders.filter((o) => o.status === 'open');
  const termList = [...new Set(open.map((o) => o.termDays))].sort((a, b) => a - b);
  const best = termList.map((termDays) => {
    const offers = open.filter((o) => o.termDays === termDays && o.side === 'offer').map((o) => o.rate);
    const requests = open.filter((o) => o.termDays === termDays && o.side === 'request').map((o) => o.rate);
    return {
      termDays,
      bestOffer: offers.length ? r(offers.reduce((a, b) => (b.lt(a) ? b : a))) : null,
      bestRequest: requests.length ? r(requests.reduce((a, b) => (b.gt(a) ? b : a))) : null,
    };
  });
  return {
    orders: open.filter((o) => o.bankId !== bank.id).map((o) => orderView(o, false, ctx)),
    mine: open.filter((o) => o.bankId === bank.id).map((o) => orderView(o, true, ctx)),
    best, minLot: m(ctx.config.limits.minLot), cash: m(balanceOf(bank, 'CASH')),
  };
}
