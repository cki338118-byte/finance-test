/**
 * Форма JSON-ответов API, как её видит клиент: деньги — строки в сумах, ставки — строки-доли, дни — числа.
 * Файл безопасно импортировать и на сервере, и в браузере (никакого движка и node:*).
 */
export type Money = string;

export interface ApiErrorBody { error: { code: string; message: string }; blockers?: { code: string; message: string }[] }

export interface MeResponse {
  bank: { id: string; name: string; status: 'active' | 'revoked' };
  game: {
    id: string; name: string; status: 'draft' | 'running' | 'paused' | 'finished';
    day: number; totalDays: number; daysLeft: number; daysInMonth: number; lessonEnd: string | null;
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
    demandLeft: Money; exposure: Money; loanTypes: string[]; collaterals: string[];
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
