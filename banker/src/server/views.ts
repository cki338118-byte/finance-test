import type Decimal from 'decimal.js';
import { dayLabel, formatPercent, formatSum, plural } from '../lib/format';
import type {
  CalendarDay, CalendarResponse, EarningsResponse, FinanceResponse, PartyRow, GapOptionView, GapView, HistoryResponse,
  InstrumentsResponse, InstrumentView, LoanOptionsResponse, MarketOrderView, MarketResponse, NormView, OfferView, OverviewResponse,
  RatingResponse, RiskView, RisksResponse, UpcomingView,
} from '../lib/api-types';
import { encumberedOf, freeBondFace, freeBondValue, govYield, maxBorrowerRate } from '../engine/assets';
import { calendarView, forecastCash, gapMessage } from '../engine/calendar';
import { dashboard } from '../engine/dashboard';
import { KIND_RU, unpaidInterest } from '../engine/deals';
import { interestForDays } from '../engine/interest';
import { balanceOf } from '../engine/ledger';
import type { MarketOrder } from '../engine/market';
import { D, ZERO, round2 } from '../engine/money';
import { capitalOf, computeNorms, NORM_LABELS, penaltyFor, requiredReserves } from '../engine/norms';
import { averageFundingRate, capitalInjectionLeft } from '../engine/operations';
import { solveAllGaps, solveGap, type GapOption } from '../engine/options';
import { earningsReport } from '../engine/pnl';
import { fundingQuote, violatedNormsCount } from '../engine/pricing';
import { assessRisks } from '../engine/risks';
import type { BankState, Day, GameContext, NormKey } from '../engine/types';
import { serializeOperationInput } from './inputs';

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
  const violated = violatedNormsCount(bank, ctx); // одно состояние банка — нормативы считаем один раз на все ставки
  const quote = (key: string, term: number | null, fx = false) => fundingQuote(bank, ctx, key, term, fx, violated);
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
  const capital = capitalOf(bank);
  const maxAllowed = capital.gt(0) ? capital.times(cfg.norms.largeExposure.limit) : ZERO; // лимит на одного заёмщика
  const bt = cfg.limits.terms.bond_buy;
  return {
    loanTypes: Object.entries(cfg.loanTypes).map(([key, v]) => ({ key, label: v.label, maxDays: v.maxDays, fee: r(v.fee), collaterals: v.collaterals })),
    collaterals: Object.entries(COLLATERAL_LABELS).map(([key, v]) => ({ key, ...v })),
    borrowers: ctx.borrowers.map((b) => {
      const left = b.demandLimit.minus(ctx.borrowerUsage[b.id] ?? ZERO);
      return {
        id: b.id, name: b.name, sector: b.sector, rating: b.rating, ratingWord: RATING_WORD[b.rating],
        maxRate: r(maxBorrowerRate(b, ctx)), demandLeft: m(left.gt(0) ? left : ZERO), exposure: m(exposure.get(b.id) ?? ZERO),
        limitRoom: m(maxAllowed.minus(exposure.get(b.id) ?? ZERO).gt(0) ? maxAllowed.minus(exposure.get(b.id) ?? ZERO) : ZERO),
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

// ---------------------------------------------------------------- календарь денег

export type CalendarMode = 'day' | 'week' | 'month' | 'game';

const sign = (direction: 'in' | 'out') => (direction === 'in' ? '+' : '−');

function gapOptionExplain(o: GapOption, label: string): string {
  if (!o.available) return o.unavailableReason ?? 'Этот вариант сейчас недоступен.';
  const days_ = days(o.termDays);
  // сколько это стоит — показывает отдельная строка карточки, здесь только что нужно сделать
  switch (o.kind) {
    case 'interbank':
      return `Провести ${label}: взять в долг ${formatSum(o.amount)} на ${days_} под ${o.rate ? formatPercent(o.rate) : '—'} годовых.`
        + `${o.approximate ? ' Ставка ориентировочная — точную покажет межбанковский рынок.' : ''}`;
    case 'repo':
      return `Провести ${label}: получить ${formatSum(o.amount)} на ${days_} под ${o.rate ? formatPercent(o.rate) : '—'} годовых под залог облигаций.`;
    case 'sell_bonds':
      return `Провести ${label}: продать облигации, чтобы получить ${formatSum(o.amount)}. Часть дохода по ним будет потеряна: продажа идёт со спредом, а доход за оставшийся срок банк уже не получит.`;
    case 'extend_deposit':
      return `Провести ${label}, когда депозит должен вернуться: договориться о продлении ${formatSum(o.amount)} ещё на ${days_} под ${o.rate ? formatPercent(o.rate) : '—'} годовых. Деньги платить не придётся.`;
    case 'cut_lending':
      return `Не выдавайте новые кредиты до ${label}: оставшиеся деньги закроют нехватку. Это совет, а не кнопка.`;
  }
}

function gapOptionView(o: GapOption, ctx: GameContext): GapOptionView {
  const executeLabel = dayLabel(o.executeOnDay, ctx.config.daysInMonth);
  return {
    kind: o.kind, title: o.title, available: o.available, unavailableReason: o.unavailableReason,
    cost: m(o.cost), rate: o.rate ? r(o.rate) : null, termDays: o.termDays, approximate: o.approximate,
    executable: o.executable, cheapest: o.cheapest, profitAfter: m(o.profitAfter),
    executeOnDay: o.executeOnDay, executeLabel,
    input: o.input ? serializeOperationInput(o.input) : null,
    marketRequest: o.marketRequest ? { amount: m(o.marketRequest.amount), termDays: o.marketRequest.termDays, rate: r(o.marketRequest.rate) } : undefined,
    explain: gapOptionExplain(o, executeLabel),
  };
}

/**
 * Календарь денег: день, неделя, месяц или весь остаток игры; остаток на конец каждого дня и строки платежей.
 * Разрывы ищутся по всему календарю, независимо от выбранного окна, и сразу приходят с вариантами решения.
 */
export function buildCalendar(bank: BankState, ctx: GameContext, mode: CalendarMode, anchor?: Day): CalendarResponse {
  const dim = ctx.config.daysInMonth;
  const a = Math.max(anchor ?? ctx.day, ctx.day);
  const view = calendarView(bank, ctx, mode, a);
  const days_: CalendarDay[] = view.days.map((d) => ({
    day: d.day, dayLabel: dayLabel(d.day, dim), opening: m(d.opening), closing: m(d.closing), net: m(d.net), belowReserve: d.belowReserve,
    lines: [...d.inflows, ...d.outflows].map((f) => ({
      direction: f.direction, amount: m(f.amount), memo: f.memo, text: `${sign(f.direction)}${formatSum(f.amount)} — ${f.memo}`,
    })),
  }));
  const gaps: GapView[] = view.gaps.map((gap) => {
    const sol = solveGap(bank, ctx, gap, { interbankBestRate: null });
    return {
      startDay: gap.startDay, endDay: gap.endDay, message: gapMessage(gap, ctx), maxShortfall: m(gap.maxShortfall),
      need: m(sol.need), repayDay: sol.repayDay, borrowDays: sol.borrowDays,
      options: sol.options.map((o) => gapOptionView(o, ctx)),
    };
  });
  return {
    mode, anchor: a, today: ctx.day, totalDays: ctx.totalDays,
    days: days_, series: days_.map((d) => ({ day: d.day, closing: d.closing })), gaps,
  };
}

// ---------------------------------------------------------------- риски

const LEVEL_WORD = { low: 'низкий', medium: 'средний', high: 'высокий' } as const;

/** Куда ведёт способ решения: ключ действия из движка → экран игрока (null — переходить некуда). */
const ACTION_HREF: Record<string, string | null> = {
  market: '/bank/market', repo: '/bank/raise', sell_bonds: '/bank/lend', calendar: '/bank/calendar',
  lend: '/bank/lend', raise: '/bank/raise', raise_capital: '/bank/raise', none: null,
};

export function buildRisks(bank: BankState, ctx: GameContext): RisksResponse {
  return {
    risks: assessRisks(bank, ctx).map((x): RiskView => ({
      key: x.key, title: x.title, level: x.level, levelWord: LEVEL_WORD[x.level], damage: m(x.damage),
      damagePct: x.damagePctOfCapital ? r(x.damagePctOfCapital) : null, cause: x.cause,
      solutions: x.solutions.map((s) => ({ label: s.label, href: ACTION_HREF[s.action] ?? null })),
    })),
  };
}

// ---------------------------------------------------------------- сколько я зарабатываю

/** Годовые показатели (ROA, ROE, NIM) по одному-двум дням были бы бессмысленны — показываем с третьего закрытого дня. */
const MIN_CLOSED_DAYS_FOR_RATIOS = 3;

const TRAFFIC_WORD = { green: 'Банк зарабатывает, всё в порядке', yellow: 'Есть на что обратить внимание', red: 'Банк работает в убыток' } as const;

export function buildEarnings(bank: BankState, ctx: GameContext): EarningsResponse {
  const e = earningsReport(bank, ctx);
  const enoughData = bank.lastClosedDay >= MIN_CLOSED_DAYS_FOR_RATIOS;
  const line = (x: (typeof e.income)[number]) => ({ key: x.key, label: x.label, received: m(x.received), accruedUnpaid: m(x.accruedUnpaid), expected: m(x.expected) });
  const ratio = (v: Decimal | null) => (enoughData && v ? r(v) : null);
  const word = e.todayProfit.gte(0) ? 'заработал' : 'потерял';
  return {
    income: e.income.map(line), expenses: e.expenses.map(line),
    grossInterestProfit: m(e.grossInterestProfit), netInterestProfit: m(e.netInterestProfit), netProfit: m(e.netProfit),
    monthProfit: m(e.monthProfit), todayProfit: m(e.todayProfit),
    roa: ratio(e.roa), roe: ratio(e.roe), nim: ratio(e.nim), enoughData,
    traffic: e.traffic, trafficWord: TRAFFIC_WORD[e.traffic],
    todayText: `За сегодня банк ${word} ${formatSum(e.todayProfit.abs())}.`,
  };
}

// ---------------------------------------------------------------- финансы и риски: сводка

const NORM_NULL_REASON: Record<NormKey, string> = {
  reserve: 'обязательств, под которые нужен резерв, пока нет', car: 'кредитов и других рисковых активов пока нет',
  lcr: 'в ближайшие 30 дней нет выплат', nsfr: 'активов пока нет', hqla: 'активов пока нет', large_exposure: 'кредитов пока нет',
};

const capFirst = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

function normViews(bank: BankState, ctx: GameContext): NormView[] {
  return computeNorms(bank, ctx).map((n) => {
    const limitText = formatPercent(n.limit);
    const need = n.direction === 'min' ? `нужно не меньше ${limitText}` : `допустимо не больше ${limitText}`;
    const valueText = n.value === null
      ? `Сейчас не считается: ${NORM_NULL_REASON[n.key]}; ${need}.`
      : `Сейчас ${formatPercent(n.value)}, ${need}.`;
    const tight = n.value !== null && (n.direction === 'min' ? n.value.lt(n.limit.times('1.1')) : n.value.gt(n.limit.times('0.9')));
    return {
      key: n.key, label: n.label, help: n.key, status: !n.ok ? 'red' : tight ? 'yellow' : 'green', ok: n.ok, valueText,
      shortfall: m(n.shortfall), finePerDay: m(penaltyFor(n, ctx.config)), mode: n.mode, message: n.message,
    };
  });
}

const CREDITOR_NAME: Record<string, string> = {
  deposit_retail: 'Вкладчики — население', deposit_corp: 'Вкладчики — предприятия', current_account: 'Владельцы текущих счетов',
  bond_issue: 'Инвесторы в облигации банка', repo: 'РЕПО: деньги под залог облигаций', emergency: 'Аварийный кредит регулятора',
};

/** Кто должен банку (дебиторы) и кому должен банк (кредиторы): действующие сделки, сложенные по контрагентам. */
function buildParties(bank: BankState, ctx: GameContext, bankNames: ReadonlyMap<string, string>): FinanceResponse['parties'] {
  const dim = ctx.config.daysInMonth;
  type Acc = { row: Omit<PartyRow, 'deals' | 'amount' | 'interest' | 'nextLabel'>; deals: number; amount: Decimal; interest: Decimal; next: number | null; noTerm: boolean };
  const group = (side: 'asset' | 'liability'): { rows: PartyRow[]; total: Decimal } => {
    const acc = new Map<string, Acc>();
    for (const d of bank.deals) {
      if (d.status !== 'active' || d.side !== side) continue;
      let key: string; let name: string; let note: string | null = null; let role: PartyRow['role'];
      if (d.kind === 'loan') {
        const br = ctx.borrowers.find((b) => b.id === d.counterpartyId);
        key = `loan:${d.counterpartyId}`; name = br?.name ?? 'Заёмщик'; role = 'borrower';
        note = br ? `Рейтинг ${br.rating} — ${RATING_WORD[br.rating]}` : null;
      } else if (d.kind === 'interbank_lend' || d.kind === 'interbank_borrow') {
        key = `ib:${d.counterpartyId}`; name = bankNames.get(d.counterpartyId ?? '') ?? 'Другой банк'; role = 'interbank';
        note = d.kind === 'interbank_lend' ? 'Межбанковский заём: вы дали деньги' : 'Межбанковский заём: вы взяли деньги';
      } else if (d.kind === 'bond_holding') {
        key = 'bonds'; name = 'Государство (облигации)'; role = 'bonds'; note = 'Облигации, которые вы купили';
      } else {
        key = d.kind; name = CREDITOR_NAME[d.kind] ?? capFirst(KIND_RU[d.kind].name); role = d.kind as PartyRow['role'];
      }
      const a = acc.get(key) ?? { row: { key, name, note, role }, deals: 0, amount: ZERO, interest: ZERO, next: null, noTerm: false };
      a.deals += 1; a.amount = a.amount.plus(d.principal); a.interest = a.interest.plus(unpaidInterest(d));
      if (d.maturityDay === null) a.noTerm = true; else a.next = a.next === null ? d.maturityDay : Math.min(a.next, d.maturityDay);
      acc.set(key, a);
    }
    const rows = [...acc.values()].map((a): PartyRow => ({
      ...a.row, deals: a.deals, amount: m(a.amount), interest: m(a.interest),
      nextLabel: a.next !== null ? dayLabel(a.next, dim) : 'без срока',
    })).sort((x, y) => D(y.amount).comparedTo(D(x.amount)) || x.name.localeCompare(y.name, 'ru'));
    return { rows, total: [...acc.values()].reduce((t, a) => t.plus(a.amount), ZERO) };
  };
  const debtors = group('asset');
  const creditors = group('liability');
  return { debtors: debtors.rows, creditors: creditors.rows, totalDebtors: m(debtors.total), totalCreditors: m(creditors.total) };
}

export function buildFinance(bank: BankState, ctx: GameContext, bankNames: ReadonlyMap<string, string> = new Map()): FinanceResponse {
  const cfg = ctx.config;
  const dim = cfg.daysInMonth;
  const cash = balanceOf(bank, 'CASH');
  const required = requiredReserves(bank, ctx);
  const active = bank.deals.filter((d) => d.status === 'active');

  const obligations = active.filter((d) => d.side === 'liability').map((d) => {
    const term = d.maturityDay === null ? null : d.maturityDay - d.startDay + 1;
    const when = d.interestMode === 'interest_day' ? `${cfg.interestDay}-го числа каждого месяца` : 'в день возврата';
    return {
      id: d.id,
      title: capFirst(KIND_RU[d.kind].name) + (d.fxUsd ? ', валютный' : '') + (term ? ` на ${days(term)}` : ''),
      amount: m(d.principal), rate: r(d.rate), fx: d.fxUsd !== null, startDay: d.startDay,
      maturityLabel: d.maturityDay === null ? 'без срока' : dayLabel(d.maturityDay, dim),
      interestText: `${formatPercent(d.rate)} годовых, проценты платятся ${when}`,
      accruedUnpaid: m(unpaidInterest(d)),
    };
  });

  const loans = active.filter((d) => d.kind === 'loan').map((d) => {
    const rating = (d.meta.rating as string) ?? 'B';
    const provision = (d.meta.provision as Decimal | undefined) ?? ZERO;
    return {
      id: d.id, borrowerName: ctx.borrowers.find((b) => b.id === d.counterpartyId)?.name ?? 'Заёмщик',
      rating, ratingWord: RATING_WORD[rating] ?? '', amount: m(d.principal), rate: r(d.rate),
      maturityLabel: dayLabel(d.maturityDay as number, dim), reserve: m(provision),
      collateralLabel: COLLATERAL_LABELS[(d.meta.collateral as string) ?? 'none']?.label ?? 'Без залога',
    };
  });

  const payments: UpcomingView[] = forecastCash(bank, ctx, ctx.day, ctx.day + dim - 1)
    .flatMap((x) => [...x.inflows, ...x.outflows])
    .slice(0, 40)
    .map((f) => ({ day: f.dueDay, dayLabel: dayLabel(f.dueDay, dim), direction: f.direction, amount: m(f.amount), memo: f.memo }));

  // штрафы: нарушения нормативов и проверки хранятся с причиной; штраф за кассовый разрыв — только в проводках
  const label = (key: string) => NORM_LABELS[key as NormKey] ?? key;
  const fines = [
    ...bank.violations.filter((v) => v.fine.gt(0)).map((v) => ({
      day: v.day, dayLabel: dayLabel(v.day, dim), label: label(v.norm), fine: m(v.fine), reason: v.reason,
    })),
    ...bank.entries.filter((e) => e.kind === 'fine_emergency').map((e) => ({
      day: e.day, dayLabel: dayLabel(e.day, dim), label: 'Кассовый разрыв',
      fine: m(e.lines.filter((l) => l.account === 'EXP_FINES').reduce((x, l) => x.plus(l.amount), ZERO)),
      reason: 'Денег не хватило на плановые платежи, банк получил аварийный кредит регулятора.',
    })),
  ].sort((x, y) => y.day - x.day);

  return {
    cash: m(cash), freeCash: m(cash.minus(required)), reserveRequired: m(required),
    obligations, loans, payments, norms: normViews(bank, ctx), fines, totalFines: m(balanceOf(bank, 'EXP_FINES')),
    parties: buildParties(bank, ctx, bankNames),
  };
}


// ---------------------------------------------------------------- история

type HistoryCategory = 'raise' | 'loan' | 'bond' | 'capital' | 'payment' | 'fine' | 'event';

/** Какие проводки показываем игроку и как они называются. Начисления, переоценки и резервы — технические, их в истории нет. */
const HISTORY_KINDS: Record<string, HistoryCategory> = {
  open_deposit_retail: 'raise', open_deposit_corp: 'raise', open_current_account: 'raise', open_interbank_borrow: 'raise',
  open_bond_issue: 'raise', open_repo: 'raise', open_emergency: 'event',
  open_loan: 'loan', loan_prepay: 'loan', loan_default: 'event',
  buy_bond: 'bond', sell_bond: 'bond', bond_maturity: 'payment',
  capital_injection: 'capital',
  repay_principal: 'payment', receive_principal: 'payment',
  fine_norm: 'fine', fine_emergency: 'fine', fine_inspection: 'fine',
  mass_withdrawal: 'event', license_revoked: 'event', interbank_loss: 'event',
};

/** Что делал игрок и что с ним происходило, по-человечески и новое сверху. Стартовые сделки банка не показываются. */
export function buildHistory(bank: BankState, ctx: GameContext, limit = 50): HistoryResponse {
  const dim = ctx.config.daysInMonth;
  const items: HistoryResponse['items'] = [];
  for (let i = bank.entries.length - 1; i >= 0 && items.length < limit; i--) {
    const e = bank.entries[i];
    const kind = HISTORY_KINDS[e.kind];
    if (!kind) continue;
    const deal = e.dealId ? bank.deals.find((d) => d.id === e.dealId) : undefined;
    if (deal?.meta.opening) continue;
    const cash = e.lines.filter((l) => l.account === 'CASH').reduce((x, l) => x.plus(l.amount), ZERO);
    const title = e.kind === 'open_loan'
      ? `Выдан кредит: ${ctx.borrowers.find((b) => b.id === deal?.counterpartyId)?.name ?? 'заёмщику'}`
      : e.memo;
    items.push({ day: e.day, dayLabel: dayLabel(e.day, dim), kind, title, cash: cash.isZero() ? null : m(cash) });
  }
  return { items };
}

// ---------------------------------------------------------------- рейтинг

export interface RatingInput { bankId: string; name: string; netProfit: Decimal; status: 'active' | 'revoked' }

/** Таблица мест по чистой прибыли; банки без лицензии — внизу и вне зачёта. Чужие идентификаторы наружу не отдаются. */
export function buildRating(rows: RatingInput[], myBankId: string): RatingResponse {
  const byProfit = (a: RatingInput, b: RatingInput) => b.netProfit.comparedTo(a.netProfit) || a.name.localeCompare(b.name, 'ru');
  const active = rows.filter((x) => x.status === 'active').sort(byProfit);
  const out = rows.filter((x) => x.status !== 'active').sort(byProfit);
  const view = (x: RatingInput, rank: number | null) => ({
    rank, name: x.name, netProfit: m(x.netProfit), mine: x.bankId === myBankId,
    note: rank === null ? 'вне зачёта: лицензия отозвана' : null,
  });
  const result = [...active.map((x, i) => view(x, i + 1)), ...out.map((x) => view(x, null))];
  return { rows: result, myRank: result.find((x) => x.mine)?.rank ?? null };
}
