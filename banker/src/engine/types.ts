import type Decimal from 'decimal.js';
import type { GameOptions } from './gameOptions';

export type Day = number;
export type Rating = 'A' | 'B' | 'C' | 'D';

export type AccountCode =
  | 'CASH' | 'BONDS' | 'LOANS' | 'INTERBANK_ASSET' | 'ACCRUED_RECEIVABLE' | 'LOAN_LOSS_RESERVE'
  | 'CURRENT_ACCOUNTS' | 'DEPOSITS_RETAIL' | 'DEPOSITS_CORP' | 'INTERBANK_LIAB' | 'BONDS_ISSUED'
  | 'REPO' | 'EMERGENCY' | 'ACCRUED_PAYABLE' | 'OPEX_PAYABLE' | 'CAPITAL_PAID' | 'RETAINED'
  | 'INC_LOAN_INTEREST' | 'INC_BOND' | 'INC_INTERBANK' | 'INC_FEES' | 'FX_RESULT'
  | 'EXP_DEPOSIT_INTEREST' | 'EXP_INTERBANK_INTEREST' | 'EXP_BOND_INTEREST' | 'EXP_REPO'
  | 'EXP_EMERGENCY' | 'EXP_OPEX' | 'EXP_CREDIT_LOSS' | 'EXP_FINES';

/** Дебет — положительная сумма, кредит — отрицательная. Сумма строк проводки всегда равна нулю. */
export interface Posting { account: AccountCode; amount: Decimal }

export interface JournalEntry {
  id: string; bankId: string; day: Day; kind: string; memo: string; dealId: string | null; lines: Posting[];
}

export type DealKind =
  | 'deposit_retail' | 'deposit_corp' | 'current_account' | 'interbank_borrow' | 'bond_issue'
  | 'repo' | 'emergency' | 'loan' | 'interbank_lend' | 'bond_holding';
export type InterestMode = 'interest_day' | 'at_maturity';

export interface Deal {
  id: string; bankId: string; kind: DealKind; side: 'asset' | 'liability';
  /** borrowerId | bankId | 'market' | 'regulator' */
  counterpartyId: string | null;
  principal: Decimal;
  /** Валютная индексация: сумма в долларах; principal хранит сумовой эквивалент по последнему курсу. */
  fxUsd: Decimal | null;
  rate: Decimal;
  startDay: Day;
  /** null — без срока (текущие счета). */
  maturityDay: Day | null;
  interestMode: InterestMode;
  accrued: Decimal; paid: Decimal; accrualThrough: Day;
  status: 'active' | 'repaid' | 'defaulted';
  carrying: Decimal;
  /** loanType, rating, collateral, provision, collateral (РЕПО), encumbered (лот облигаций) … */
  meta: Record<string, unknown>;
}

export interface CashFlow {
  id: string; bankId: string; dealId: string | null; dueDay: Day;
  kind: 'principal' | 'interest' | 'opex'; direction: 'in' | 'out';
  amount: Decimal; status: 'scheduled' | 'paid' | 'cancelled'; memo: string; paidDay: Day | null;
}

export type NormKey = 'reserve' | 'car' | 'lcr' | 'nsfr' | 'hqla' | 'large_exposure';

export interface NormResult {
  key: NormKey; label: string; value: Decimal | null; limit: Decimal; direction: 'min' | 'max';
  ok: boolean; shortfall: Decimal; mode: 'allow' | 'forbid'; message: string;
}

export interface Violation {
  id: string; bankId: string; day: Day; norm: NormKey; value: Decimal | null; limit: Decimal;
  shortfall: Decimal; fine: Decimal; reason: string;
}

export interface Offer {
  id: string; bankId: string; kind: 'deposit_retail' | 'deposit_corp'; amount: Decimal; termDays: number;
  rate: Decimal; expiresDay: Day; status: 'open' | 'accepted' | 'declined' | 'expired';
}

export interface NewsItem { gameId: string; bankId: string | null; day: Day; kind: string; text: string }

export interface Snapshot {
  cash: Decimal; freeCash: Decimal; reserveRequired: Decimal; hqla: Decimal; monthProfit: Decimal; norms: NormResult[];
}

export interface Pending {
  entries: JournalEntry[]; dealsNew: Deal[]; dealsTouched: Set<string>;
  flowsNew: CashFlow[]; flowsTouched: Set<string>;
  violationsNew: Violation[]; newsNew: NewsItem[]; offersTouched: Set<string>; bankTouched: boolean;
}

export interface BankState {
  id: string; gameId: string; name: string; status: 'active' | 'revoked'; revokedDay: Day | null;
  emergencyStreak: number; lowCarStreak: number; /** Дней подряд капитал ниже минимального уставного капитала. */ lowCapitalStreak: number;
  lastClosedDay: Day; capitalInjected: Decimal;
  entries: JournalEntry[]; deals: Deal[]; flows: CashFlow[]; violations: Violation[]; offers: Offer[];
  pending: Pending;
}

// ---------- Настройки игры ----------

export interface RateBucket { upToDays: number; rate: Decimal }
export interface NormConfig { limit: Decimal; mode: 'allow' | 'forbid'; fine: { fixed: Decimal; pct: Decimal } }
export interface LoanTypeConfig { label: string; maxDays: number; fee: Decimal; collaterals: string[] }
export interface MaturityFactor { short: Decimal; long: Decimal }

export interface GameConfig {
  daysInMonth: number;
  interestDay: number;
  rates: {
    currentAccount: Decimal;
    depositRetail: RateBucket[];
    depositCorp: RateBucket[];
    fxDeposit: Decimal;
    bondIssue: Decimal;
    interbankRef: Decimal; interbankSpread: Decimal;
    repo: Decimal; repoHaircut: Decimal;
    govBase: Decimal; govSlope: Decimal;
    bondSellSpread: Decimal;
    emergencyRate: Decimal; emergencyFine: Decimal;
    extensionPremium: Decimal;
    violationPremium: Decimal;
  };
  limits: {
    dailyRaise: Record<string, Decimal>;
    capitalInjectionShare: Decimal;
    minLot: Decimal;
    terms: Record<string, { min: number; max: number }>;
  };
  norms: { reserve: NormConfig; car: NormConfig; lcr: NormConfig; nsfr: NormConfig; hqla: NormConfig; largeExposure: NormConfig };
  reserveRates: { uzs: Decimal; fx: Decimal };
  lcr: { horizonDays: number; runoffCurrent: Decimal; inflowFactor: Decimal; inflowCap: Decimal };
  nsfr: { longDays: number; asf: Record<string, MaturityFactor>; rsf: Record<string, MaturityFactor> };
  riskWeights: {
    ratings: Record<Rating, Decimal>; collateralAdj: Record<string, Decimal>; interbank: Decimal; fxOpenPosition: Decimal;
  };
  loanTypes: Record<string, LoanTypeConfig>;
  pdPerMonth: Record<Rating, Decimal>;
  lgd: Record<string, Decimal>;
  maxRateByRating: Record<Rating, Decimal>;
  opexAnnualRate: Decimal;
  recoveryRate: Decimal;
  license: { carMin: Decimal; carDays: number; emergencyDays: number; minCapital: Decimal; minCapitalDays: number };
  inspection: { autoProbability: Decimal; fineMultiplier: number; minViolations: number };
  riskThresholds: {
    concentrationHigh: Decimal; concentrationMedium: Decimal;
    lossHigh: Decimal; lossMedium: Decimal;
    interestShock: Decimal; fxShock: Decimal;
  };
  fx: { initialRate: Decimal };
}

export interface MarketState { baseShift: Decimal; crisis: boolean; depositCapacityFactor: Decimal }

export interface Borrower {
  id: string; name: string; sector: string; rating: Rating; demandLimit: Decimal;
  collaterals: string[]; loanTypes: string[]; maxRateBase: Decimal;
}

export interface GameContext {
  gameId: string; day: Day; totalDays: number;
  status: 'draft' | 'running' | 'paused' | 'finished';
  config: GameConfig; market: MarketState; fxRate: Decimal;
  /** Параметры игры: случайные дефолты, автопроверки, показ рейтинга. */
  options: GameOptions;
  borrowers: Borrower[]; borrowerUsage: Record<string, Decimal>;
  seed: number; newId: () => string;
}

// ---------- Операции ----------

export type OperationInput =
  | { type: 'raise'; instrument: 'deposit_retail' | 'deposit_corp' | 'current_account' | 'bond_issue'; amount: Decimal; termDays?: number; fx?: boolean }
  | { type: 'repo'; amount: Decimal; termDays: number }
  | { type: 'capital'; amount: Decimal }
  | { type: 'loan'; loanType: string; borrowerId: string; amount: Decimal; rate: Decimal; termDays: number; collateral: string; paymentMode: InterestMode }
  | { type: 'bond_buy'; termDays: number; face: Decimal }
  | { type: 'bond_sell'; lotId: string; face: Decimal }
  | { type: 'extend_deposit'; dealId: string; extraDays: number; amount: Decimal }
  | { type: 'accept_offer'; offerId: string };

export interface Blocker { code: string; message: string }
export interface Warning { code: string; severity: 'info' | 'warn' | 'danger'; message: string }

export interface LoanAssessment {
  expectedIncome: Decimal; fee: Decimal; expectedLoss: Decimal; reserve: Decimal;
  netExpected: Decimal; fundingCost: Decimal; netAfterFunding: Decimal; maxBorrowerRate: Decimal;
  verdict: 'good' | 'risky' | 'bad'; reasons: string[];
  schedule: { day: Day; kind: 'interest' | 'principal'; amount: Decimal }[];
}
