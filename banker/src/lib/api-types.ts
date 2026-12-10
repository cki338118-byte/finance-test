/**
 * Форма JSON-ответов API, как её видит клиент: деньги — строки в сумах, ставки — строки-доли, дни — числа.
 * Файл безопасно импортировать и на сервере, и в браузере (никакого движка и node:*).
 */
export type Money = string;

export interface ApiErrorBody { error: { code: string; message: string }; blockers?: { code: string; message: string }[] }

export interface MeResponse {
  bank: { id: string; name: string; status: 'active' | 'revoked' };
  /** Преподаватель смотрит этот банк только на чтение («Зайти в банк» в панели). */
  viewer: boolean;
  game: {
    id: string; name: string; status: 'draft' | 'running' | 'paused' | 'finished';
    day: number; totalDays: number; daysLeft: number; daysInMonth: number; lessonEnd: string | null;
    /** Показывает ли преподаватель рейтинг игрокам. */
    showRating: boolean;
  };
}

export type Level = 'green' | 'yellow' | 'red';

export interface KpiView { key: string; label: string; value: Money; unit: 'money' | 'count'; status: Level; help: string }
export interface AlertView { code: string; severity: 'info' | 'warn' | 'danger'; message: string }
export interface UpcomingView { day: number; dayLabel: string; direction: 'in' | 'out'; amount: Money; memo: string }
export interface OfferView { id: string; kind: string; amount: Money; termDays: number; rate: string; expiresDay: number; expiresLabel: string; text: string }
export interface NewsView { id: number; day: number; kind: string; text: string }
export interface GapAdviceView { startDay: number; message: string; cheapest: { kind: string; title: string; cost: Money } | null }

export interface OverviewResponse {
  kpis: KpiView[];
  threeAnswers: { money: string; earned: string; problems: string };
  alerts: AlertView[];
  upcoming: UpcomingView[];
  gapAdvice: GapAdviceView[];
  offers: OfferView[];
  news?: NewsView[];
}

export interface InstrumentView {
  key: 'deposit_retail' | 'deposit_corp' | 'current_account' | 'interbank' | 'bond_issue' | 'repo' | 'capital';
  title: string; blurb: string;
  termMin: number | null; termMax: number | null;
  /** Одна ставка (текущие счета, РЕПО). */
  rate: string | null;
  /** Ставка по срокам (депозиты, облигации). */
  rateByTerm?: { days: number; rate: string }[];
  /** Ставка по валютному депозиту. */
  fxRate?: string;
  fxAvailable: boolean;
  limitLeft: Money | null;
  maxAmount?: Money;
  available: boolean; unavailableReason?: string;
  link?: string;
}
export interface InstrumentsResponse {
  instruments: InstrumentView[];
  offers: OfferView[];
  reserveRates: { uzs: string; fx: string };
  fxRate: string;
}

export interface LoanOptionsResponse {
  loanTypes: { key: string; label: string; maxDays: number; fee: string; collaterals: string[] }[];
  collaterals: { key: string; label: string; hint: string }[];
  borrowers: {
    id: string; name: string; sector: string; rating: 'A' | 'B' | 'C' | 'D'; ratingWord: string; maxRate: string;
    demandLeft: Money; exposure: Money;
    /** Сколько ещё можно выдать этому заёмщику, не нарушив норматив «Крупные кредиты одному заёмщику» (лимит минус уже выданное). */
    limitRoom: Money;
    loanTypes: string[]; collaterals: string[];
  }[];
  fundingRate: string | null;
  cash: Money;
  bonds: {
    yieldByTerm: { days: number; yield: string }[];
    lots: { id: string; face: Money; free: Money; maturityDay: number; maturityLabel: string; carrying: Money }[];
    freeFace: Money; buyTerms: { min: number; max: number };
  };
}

export interface MarketOrderView {
  id: string; bankName: string; reliability: Level; side: 'offer' | 'request'; sideText: string;
  amount: Money; remaining: Money; rate: string; termDays: number; maturityDay: number; interest: Money; explain: string; mine: boolean;
}
export interface MarketResponse {
  orders: MarketOrderView[]; mine: MarketOrderView[];
  best: { termDays: number; bestOffer: string | null; bestRequest: string | null }[];
  minLot: Money; cash: Money;
}

export interface CalendarLine { direction: 'in' | 'out'; amount: Money; memo: string; text: string }
export interface CalendarDay { day: number; dayLabel: string; opening: Money; closing: Money; net: Money; belowReserve: boolean; lines: CalendarLine[] }
export interface GapOptionView {
  kind: 'interbank' | 'repo' | 'sell_bonds' | 'extend_deposit' | 'cut_lending'; title: string; available: boolean; unavailableReason?: string;
  cost: Money; rate: string | null; termDays: number; approximate: boolean; executable: boolean; cheapest: boolean; profitAfter: Money;
  executeOnDay: number; executeLabel: string;
  /** Готовая операция в формате входа API (null — вариант не проводится кнопкой). */
  input: Record<string, unknown> | null;
  marketRequest?: { amount: Money; termDays: number; rate: string };
  explain: string;
}
export interface GapView {
  startDay: number; endDay: number; message: string; maxShortfall: Money; need: Money; repayDay: number | null; borrowDays: number;
  options: GapOptionView[];
}
export interface CalendarResponse {
  mode: 'day' | 'week' | 'month' | 'game'; anchor: number; today: number; totalDays: number;
  days: CalendarDay[]; series: { day: number; closing: Money }[]; gaps: GapView[];
}

export interface RiskView {
  key: 'liquidity' | 'credit' | 'interest' | 'fx' | 'concentration'; title: string; level: 'low' | 'medium' | 'high'; levelWord: string;
  damage: Money; damagePct: string | null; cause: string; solutions: { label: string; href: string | null }[];
}
export interface RisksResponse { risks: RiskView[] }

export interface EarningLineView { key: string; label: string; received: Money; accruedUnpaid: Money; expected: Money }
export interface EarningsResponse {
  income: EarningLineView[]; expenses: EarningLineView[];
  grossInterestProfit: Money; netInterestProfit: Money; netProfit: Money; monthProfit: Money; todayProfit: Money;
  roa: string | null; roe: string | null; nim: string | null; enoughData: boolean;
  traffic: Level; trafficWord: string; todayText: string;
}

export interface NormView {
  key: string; label: string; help: string; status: Level; ok: boolean; valueText: string; shortfall: Money; finePerDay: Money;
  mode: 'allow' | 'forbid'; message: string;
}
export interface FinanceResponse {
  cash: Money; freeCash: Money; reserveRequired: Money;
  obligations: { id: string; title: string; amount: Money; rate: string; fx: boolean; startDay: number; maturityLabel: string; interestText: string; accruedUnpaid: Money }[];
  loans: { id: string; borrowerName: string; rating: string; ratingWord: string; amount: Money; rate: string; maturityLabel: string; reserve: Money; collateralLabel: string }[];
  payments: UpcomingView[];
  norms: NormView[];
  fines: { day: number; dayLabel: string; label: string; fine: Money; reason: string }[];
  totalFines: Money;
  /** «Дебиторы и кредиторы»: кто должен банку и кому должен банк (по действующим сделкам, группами по контрагентам). */
  parties: { debtors: PartyRow[]; creditors: PartyRow[]; totalDebtors: Money; totalCreditors: Money };
}
export interface PartyRow {
  key: string; name: string; note: string | null;
  role: 'borrower' | 'interbank' | 'bonds' | 'deposit_retail' | 'deposit_corp' | 'current_account' | 'bond_issue' | 'repo' | 'emergency';
  deals: number; amount: Money; interest: Money; nextLabel: string;
}

export interface HistoryItem { day: number; dayLabel: string; kind: string; title: string; cash: Money | null }
export interface HistoryResponse { items: HistoryItem[] }

export interface RatingRowView { rank: number | null; name: string; netProfit: Money; mine: boolean; note: string | null }
export interface RatingResponse { rows: RatingRowView[]; myRank: number | null }

// ---- операции: предпросмотр и подтверждение (то, что приходит из POST /api/bank/preview и /commit; Decimal сервер отдаёт строками) ----
export interface BlockerView { code: string; message: string }
export interface NormSnapshotView {
  key: string; label: string; value: string | null; limit: string; direction: 'min' | 'max'; ok: boolean; shortfall: Money; mode: 'allow' | 'forbid'; message: string;
}
export interface SnapshotView { cash: Money; freeCash: Money; reserveRequired: Money; hqla: Money; monthProfit: Money; norms: NormSnapshotView[] }
export interface LoanAssessmentView {
  expectedIncome: Money; fee: Money; expectedLoss: Money; reserve: Money; netExpected: Money; fundingCost: Money; netAfterFunding: Money;
  maxBorrowerRate: string; verdict: 'good' | 'risky' | 'bad'; reasons: string[];
  schedule: { day: number; kind: 'interest' | 'principal'; amount: Money }[];
}
export interface PreviewView {
  ok: boolean; blockers: BlockerView[]; warnings: AlertView[]; headline: string;
  terms: { amount: Money; rate: string | null; termDays: number | null; startDay: number; maturityDay: number | null; totalInterest: Money; interestDays: number[]; principalDay: number | null };
  flows: { day: number; direction: 'in' | 'out'; amount: Money; memo: string }[];
  before: SnapshotView; after: SnapshotView;
  normImpact: { key: string; before: string | null; after: string | null; violated: boolean; newViolation: boolean; finePerDay: Money }[];
  profit: { thisMonth: Money; untilMaturity: Money }; loan: LoanAssessmentView | null; termsHash: string;
}
export interface CommitResponse { status: 'applied' | 'replayed'; preview: PreviewView }
