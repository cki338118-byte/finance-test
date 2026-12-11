# «БАНКИР» — Этап 1: финансовый движок, база данных, тесты

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Полностью рабочий и протестированный финансовый движок банка (деньги, проводки, сделки, календарь, нормативы, риски, события, закрытие дня) плюс слой Postgres с транзакциями, идемпотентностью и защитой от гонок — без интерфейса.

**Architecture:** Движок — чистые функции TypeScript над состоянием банка в памяти (`BankState`), без обращения к базе. Операция = `applyOperation` над копией состояния; «предпросмотр» и «подтверждение» идут по одному коду. Слой `src/server` загружает состояние банка из Postgres под блокировкой, вызывает движок и записывает накопленные изменения (`bank.pending`) одной транзакцией. Деньги везде `Decimal`.

**Tech Stack:** TypeScript, Node 22, `decimal.js`, `postgres` (porsager), Vitest, PostgreSQL 16 (локальный кластер для тестов, Supabase в продакшене).

**Spec:** `docs/superpowers/specs/2026-12-06-banker-simulator-design.md` (далее «дизайн»). Этапы 2–4 (экраны игрока, администратор, демо/документация) получат отдельные планы после завершения этого.

## Global Constraints

- Папка проекта `banker/`; существующие файлы корня репозитория не менять. Таблицы только в схеме `banker`, на всех включён RLS без политик.
- Деньги — только `Decimal` (`decimal.js`), в БД `numeric(24,2)`, округление `ROUND_HALF_UP` до 2 знаков (тийины) в момент проводки; `number` для денег запрещён (проверяется тестом-линтером в Task 1).
- Проценты простые, база 365: `сумма × ставка × дни / 365`. Пример-эталон: 200 млрд × 18% × 30 дней = **2 958 904 109,59**.
- Срок включительно: `termDays = maturityDay − startDay + 1`; привлечено 1-го на 21 день → возврат 21-го. Операции проводятся утром дня, плановые платежи — вечером при закрытии дня.
- Месяц = 30 игровых дней; «день процентов» по умолчанию 25-й (дни 25, 55, 85…). Проценты по депозитам/облигациям/кредитам (режим `interest_day`) платятся в первый день процентов, не раньше окончания сделки, и по накопленному итогу; межбанк, РЕПО, аварийный кредит — вместе с основной суммой (`at_maturity`).
- Нормативы по умолчанию: резерв 4% (сумовые депозиты) и 7% (валютные), CAR ≥ 12%, LCR ≥ 100%, NSFR ≥ 100%, высоколиквидные активы ≥ 10% активов, крупный риск ≤ 25% капитала. Штраф за день на норматив = 0,5 млрд + 2% размера нарушения.
- Жёсткие границы: деньги не уходят в минус от действия игрока; нехватка при плановом платеже закрывается аварийным кредитом регулятора (ставка 30%, штраф 1% нового долга); лицензия отзывается при капитале ≤ 0, CAR < 4% два дня подряд или аварийном кредите 5 дней подряд.
- Тексты для игрока — по-русски, простыми словами, суммы «2,959 млрд сумов» / «850 млн сумов», дни «30-го числа».
- Валюта учёта — суммы; доллар — индексация (`fxUsd` × курс), без валютных касс.
- Идентификаторы в коде — английские; все строки для игроков — только через `src/engine/ru.ts` и `src/lib/format.ts`.
- Каждый тест, меняющий банк, заканчивается `expectBalanced(bank)` (баланс + сверка сделок с проводками).

## Review Focus

Входы и условия, которые дизайн подразумевает, но которые легко не проверить; тест каждого закреплён в задаче-владельце.

1. **Некорректные суммы** (ноль, отрицательные, `"abc"`, больше 2 знаков после запятой в тийинах, больше доступных денег) → список `blockers`, а не исключение — Task 8.
2. **Операция не в то время/не тем игроком** (игра не запущена, на паузе, завершена, лицензия банка отозвана) → блокировка с понятной причиной — Task 8.
3. **Пустой банк и деление на ноль** в нормативах (капитал 0, нет оттоков, нет активов) → без `NaN`/исключений, норматив «выполнен» — Task 7.
4. **Условия изменились между просмотром и подтверждением** (администратор поменял ставку) → подтверждение отклонено с причиной `terms_changed` — Tasks 8 и 21.
5. **Закрытие дня дважды / одновременно / «перейти к дню N»** → день проводится ровно один раз, пропущенные дни по очереди — Tasks 11 и 22.

---

## Структура файлов

```
banker/
  package.json  tsconfig.json  vitest.config.ts  .gitignore  .env.example
  scripts/test-db.sh                       локальный Postgres 16 для тестов
  db/schema.sql                            схема banker (идемпотентная)
  src/lib/format.ts                        форматирование сумм, процентов, дат (рус.)
  src/engine/
    money.ts interest.ts types.ts config.ts ru.ts
    ledger.ts reconcile.ts bank.ts          проводки, баланс, состояние банка, pending
    deals.ts  pricing.ts                    сделки-обязательства, график платежей, ставки
    assets.ts                               кредиты, облигации, межбанковские размещения
    calendar.ts options.ts                  прогноз, кассовые разрывы, варианты решения
    norms.ts risks.ts pnl.ts dashboard.ts   нормативы/штрафы, риски, прибыль, KPI
    operations.ts                           applyOperation / previewOperation
    day.ts license.ts events.ts market.ts   закрытие дня, лицензия, события, межбанк
    seed.ts rng.ts                          стартовый банк и заёмщики, детерминированный ГСЧ
  src/server/
    db.ts persistence.ts service.ts         подключение, загрузка/сохранение, сервисные функции
  tests/                                    helpers.ts + *.test.ts (движок) + db/*.test.ts (Postgres)
```

## Общие контракты (используются всеми задачами)

```ts
// src/engine/money.ts
export type Money = Decimal;
export const D: (v: Decimal.Value) => Decimal;          // new Decimal(v); бросает на NaN
export const ZERO: Decimal;
export const BN: (billions: Decimal.Value) => Decimal;  // млрд → суммы (×1e9)
export const round2: (x: Decimal) => Decimal;           // HALF_UP, 2 знака
export const sum: (xs: Decimal[]) => Decimal;
export function parseAmount(v: unknown): Decimal | null; // null если не число, ≤0 или >2 знаков после запятой

// src/engine/interest.ts
export const DAYS_IN_YEAR = 365;
export function termDays(startDay: number, maturityDay: number): number;           // включительно
export function interestForDays(principal: Decimal, rate: Decimal, days: number): Decimal; // round2(p*r*d/365)

// src/engine/types.ts (основное)
export type Day = number;
export type AccountCode =
  | 'CASH' | 'BONDS' | 'LOANS' | 'INTERBANK_ASSET' | 'ACCRUED_RECEIVABLE' | 'LOAN_LOSS_RESERVE'
  | 'CURRENT_ACCOUNTS' | 'DEPOSITS_RETAIL' | 'DEPOSITS_CORP' | 'INTERBANK_LIAB' | 'BONDS_ISSUED'
  | 'REPO' | 'EMERGENCY' | 'ACCRUED_PAYABLE' | 'CAPITAL_PAID' | 'RETAINED'
  | 'INC_LOAN_INTEREST' | 'INC_BOND' | 'INC_INTERBANK' | 'INC_FEES' | 'FX_RESULT'
  | 'EXP_DEPOSIT_INTEREST' | 'EXP_INTERBANK_INTEREST' | 'EXP_BOND_INTEREST' | 'EXP_REPO'
  | 'EXP_EMERGENCY' | 'EXP_OPEX' | 'EXP_CREDIT_LOSS' | 'EXP_FINES';
export interface Posting { account: AccountCode; amount: Decimal }  // дебет +, кредит −
export interface JournalEntry { id: string; bankId: string; day: Day; kind: string; memo: string; dealId: string | null; lines: Posting[] }
export type DealKind = 'deposit_retail' | 'deposit_corp' | 'current_account' | 'interbank_borrow' | 'bond_issue'
  | 'repo' | 'emergency' | 'loan' | 'interbank_lend' | 'bond_holding';
export type InterestMode = 'interest_day' | 'at_maturity';
export interface Deal {
  id: string; bankId: string; kind: DealKind; side: 'asset' | 'liability';
  counterpartyId: string | null;            // borrowerId | bankId | 'market' | 'regulator'
  principal: Decimal; fxUsd: Decimal | null; rate: Decimal;
  startDay: Day; maturityDay: Day | null;   // null — без срока (текущие счета)
  interestMode: InterestMode; accrued: Decimal; paid: Decimal; accrualThrough: Day;
  status: 'active' | 'repaid' | 'defaulted'; carrying: Decimal;
  meta: Record<string, unknown>;            // loanType, rating, collateral, provision, lotEncumbered, lotId…
}
export interface CashFlow {
  id: string; bankId: string; dealId: string | null; dueDay: Day;
  kind: 'principal' | 'interest' | 'opex'; direction: 'in' | 'out';
  amount: Decimal; status: 'scheduled' | 'paid' | 'cancelled'; memo: string; paidDay: Day | null;
}
export interface Pending { entries: JournalEntry[]; dealsNew: Deal[]; dealsTouched: Set<string>;
  flowsNew: CashFlow[]; flowsTouched: Set<string>; violationsNew: Violation[]; newsNew: NewsItem[]; bankTouched: boolean }
export interface BankState { id: string; gameId: string; name: string; status: 'active' | 'revoked'; revokedDay: Day | null;
  emergencyStreak: number; lowCarStreak: number; lastClosedDay: Day; capitalInjected: Decimal;
  entries: JournalEntry[]; deals: Deal[]; flows: CashFlow[]; violations: Violation[]; offers: Offer[]; pending: Pending }
export interface GameContext { gameId: string; day: Day; totalDays: number;
  status: 'draft' | 'running' | 'paused' | 'finished'; config: GameConfig; market: MarketState; fxRate: Decimal;
  borrowers: Borrower[]; borrowerUsage: Record<string, Decimal>; seed: number; newId: () => string }
export type OperationInput =
  | { type: 'raise'; instrument: 'deposit_retail' | 'deposit_corp' | 'current_account' | 'bond_issue'; amount: Decimal; termDays?: number; fx?: boolean }
  | { type: 'repo'; amount: Decimal; termDays: number }
  | { type: 'capital'; amount: Decimal }
  | { type: 'loan'; loanType: string; borrowerId: string; amount: Decimal; rate: Decimal; termDays: number; collateral: string; paymentMode: InterestMode }
  | { type: 'bond_buy'; termDays: number; face: Decimal }
  | { type: 'bond_sell'; lotId: string; face: Decimal }
  | { type: 'extend_deposit'; dealId: string; extraDays: number; amount: Decimal }
  | { type: 'accept_offer'; offerId: string };
export interface Blocker { code: string; message: string }          // message — по-русски
export interface Warning { code: string; severity: 'info' | 'warn' | 'danger'; message: string }
```

Остальные типы, на которые ссылаются контракты выше, **все объявляются в `types.ts` в Task 2**, чтобы код компилировался с самого начала:
`GameConfig`, `Borrower`, `MarketState { baseShift: Decimal; crisis: boolean; depositCapacityFactor: Decimal }`,
`Violation { id; bankId; day; norm: NormKey; value: Decimal | null; limit: Decimal; shortfall: Decimal; fine: Decimal; reason: string }`,
`Offer { id; bankId; kind: 'deposit_retail' | 'deposit_corp'; amount: Decimal; termDays: number; rate: Decimal; expiresDay: Day; status: 'open' | 'accepted' | 'declined' | 'expired' }`,
`NewsItem { gameId; bankId: string | null; day: Day; kind: string; text: string }`,
`Snapshot { cash; freeCash; reserveRequired; hqla; monthProfit: Decimal; norms: NormResult[] }`, `NormKey`, `NormResult` (форма — в Task 7),
`LoanAssessment` (форма — в Task 9). Модули `operations.ts`, `calendar.ts`, `options.ts` экспортируют свои интерфейсы сами.

---

### Task 1: Каркас проекта, деньги, проценты

**Files:**
- Create: `banker/package.json`, `banker/tsconfig.json`, `banker/vitest.config.ts`, `banker/.gitignore`, `banker/.env.example`
- Create: `banker/src/engine/money.ts`, `banker/src/engine/interest.ts`
- Test: `banker/tests/money.test.ts`, `banker/tests/interest.test.ts`, `banker/tests/no-float-money.test.ts`

**Interfaces:** Produces `money.ts` и `interest.ts` из «Общих контрактов».

- [ ] **Step 1: Каркас.** `package.json` (`"type":"module"`, скрипты `test` = `vitest run --exclude tests/db/**`, `test:db` = `vitest run tests/db`, `typecheck` = `tsc --noEmit`), зависимости `decimal.js`, `postgres`, dev: `typescript`, `vitest`, `@types/node`. `npm install` в `banker/`. `.env.example`: `DATABASE_URL`, `SESSION_SECRET`, `ADMIN_PASSWORD`, `TEST_DATABASE_URL`.
- [ ] **Step 2: Падающие тесты.**
```ts
test('пример из ТЗ: 200 млрд × 18% × 30 дней', () =>
  expect(interestForDays(BN(200), D('0.18'), 30).toFixed(2)).toBe('2958904109.59'));
test('срок включительно', () => { expect(termDays(1, 21)).toBe(21); expect(termDays(1, 30)).toBe(30); });
test('parseAmount', () => {
  expect(parseAmount('100.50')?.toFixed(2)).toBe('100.50');
  for (const bad of ['abc', '', '-5', '0', '1.005', NaN, null, undefined]) expect(parseAmount(bad)).toBeNull();
});
test('BN(2.5) = 2 500 000 000', () => expect(BN('2.5').toFixed(0)).toBe('2500000000'));
```
`no-float-money.test.ts`: читает все файлы `src/engine/**/*.ts` и падает, если встречает `parseFloat(`, `Number(` или `Math.round(` вне строк-комментариев с пометкой `// float-ok` (в движке допустимы только для дней и счётчиков).
- [ ] **Step 3: Run** `cd banker && npx vitest run tests/money.test.ts tests/interest.test.ts` → FAIL (модулей нет).
- [ ] **Step 4: Реализовать** `money.ts` (глобально `Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP })`) и `interest.ts`.
- [ ] **Step 5: Run** `npx vitest run` → PASS. **Commit** `feat(banker): money and interest primitives`.

### Task 2: Типы, настройки по умолчанию, форматирование

**Files:**
- Create: `banker/src/engine/types.ts`, `config.ts`, `ru.ts`, `banker/src/lib/format.ts`, `banker/tests/helpers.ts`
- Test: `banker/tests/config.test.ts`, `banker/tests/format.test.ts`

**Interfaces:**
- Produces: `types.ts` (контракты выше + `GameConfig`, `Borrower`, `MarketState`, …), `defaultConfig(): GameConfig`, `format.ts`: `formatSum(x: Decimal): string`, `formatPercent(x: Decimal, digits?: number): string`, `dayOrdinal(day: Day, daysInMonth?: number): string`; `tests/helpers.ts`: `testConfig(over?: DeepPartial<GameConfig>): GameConfig`, `makeCtx(over?: Partial<GameContext>): GameContext` (день 1, running, счётчик id `id-1…`), `makeBank(ctx, opts?: { cash?: Decimal; bondsFace?: Decimal; bondsTermDays?: number }): BankState`, `expectBalanced(bank: BankState): void`.
- `GameConfig` содержит (все значения из дизайна §8, §10, §18; подробности ставок — «ориентиры»): `daysInMonth: 30`, `interestDay: 25`, `rates` (текущие счета 0.03; депозиты населения/предприятий по корзинам срока 7–30 и 31–60 дн.; межбанк-ориентир и спред; РЕПО 0.15 и дисконт 0.05; облигации банка; база доходности гособлигаций и надбавка за срок; ставка и штраф аварийного кредита; надбавка за продление 0.015; спред продажи облигаций), `limits` (дневной лимит привлечения по инструментам; лимит капитала акционеров 0.20), `norms` (значения, `mode: 'allow' | 'forbid'` по каждому, штраф `fixed`/`pct`), `reserveRates { uzs: 0.04, fx: 0.07 }`, `riskWeights` по рейтингам A–D и поправки обеспечения, `nsfrFactors`, `loanTypes` (макс. срок, комиссия, допустимое обеспечение), `pdPerMonth { A: 0.003, B: 0.01, C: 0.03, D: 0.08 }`, `lgd { none: 0.6, equipment: 0.45, real_estate: 0.35, guarantee: 0.4, cash: 0.05 }`, `opexAnnualRate: 0.025`, `recoveryRate: 0.5`, `license { carMin: 0.04, carDays: 2, emergencyDays: 5 }`, `inspection { autoProbability: 0.15, fineMultiplier: 2, minViolations: 2 }`, `riskThresholds`.

- [ ] **Step 1: Падающие тесты** (`format.test.ts`):
```ts
expect(formatSum(D('2958904109.59'))).toBe('2,959 млрд сумов');
expect(formatSum(BN(200))).toBe('200 млрд сумов');
expect(formatSum(D('850000000'))).toBe('850 млн сумов');
expect(formatPercent(D('0.18'))).toBe('18%');
expect(dayOrdinal(30)).toBe('30-го числа');
expect(dayOrdinal(55)).toBe('25-го числа');   // день 55 — 25-е число второго месяца
```
`config.test.ts`: все ставки в `(0, 1)`; для каждого рейтинга A–D есть PD и вес риска; `defaultConfig()` — глубокая копия (изменение копии не влияет на следующий вызов).
- [ ] **Step 2: Run** → FAIL. **Step 3: Реализовать** `types.ts`, `config.ts`, `format.ts` (отрицательные суммы с «−», округление до 3 знаков для млрд с отбрасыванием хвостовых нулей, «млн» для |x| < 1 млрд, «тыс.» не используется), `ru.ts` (пустой словарь-объект, наполняется задачами) и `tests/helpers.ts`. `makeBank` создаёт проводки напрямую (капитал = деньги + стоимость облигаций), чтобы `cash` был ровно заданным.
- [ ] **Step 4: Run** `npx vitest run` → PASS. **Commit** `feat(banker): types, default config, formatting`.

### Task 3: Книга проводок и состояние банка

**Files:**
- Create: `banker/src/engine/ledger.ts`, `bank.ts`
- Test: `banker/tests/ledger.test.ts`

**Interfaces:**
- Consumes: `types.ts`, `money.ts`.
- Produces:
```ts
export class LedgerError extends Error {}
export const ACCOUNT_KIND: Record<AccountCode, 'asset' | 'liability' | 'equity' | 'income' | 'expense'>;
export function createBank(ctx: GameContext, id: string, name: string): BankState;
export function postEntry(bank: BankState, e: { day: Day; kind: string; memo: string; dealId?: string | null; lines: Posting[] }, ctx: GameContext): JournalEntry; // бросает LedgerError, если Σ строк ≠ 0 или строка не 2 знака
export function balanceOf(bank: BankState, account: AccountCode): Decimal;      // «естественный» знак: активы/расходы — дебет, остальное — кредит
export function balanceSheet(bank: BankState): { assets: Decimal; liabilities: Decimal; equity: Decimal; profit: Decimal; diff: Decimal };
export function profitBetween(bank: BankState, fromDay: Day, toDay: Day): Decimal;   // доходы − расходы по проводкам
export function cloneBank(bank: BankState): BankState;                          // Decimal разделяются (неизменяемы); pending клонируется
export function drainPending(bank: BankState): Pending;                         // отдаёт накопленное и обнуляет
export function addDeal(bank: BankState, d: Deal): void;  export function addFlow(bank: BankState, f: CashFlow): void;
export function touchDeal(bank: BankState, d: Deal): void; export function touchFlow(bank: BankState, f: CashFlow): void;
```

- [ ] **Step 1: Падающие тесты:**
```ts
test('проводка с нулевой суммой принимается и меняет остатки', () => {
  postEntry(bank, { day: 1, kind: 'raise', memo: 'm', lines: [{ account: 'CASH', amount: BN(100) }, { account: 'DEPOSITS_CORP', amount: BN(-100) }] }, ctx);
  expect(balanceOf(bank, 'CASH').eq(BN(100))).toBe(true);
  expect(balanceOf(bank, 'DEPOSITS_CORP').eq(BN(100))).toBe(true);
  expect(balanceSheet(bank).diff.isZero()).toBe(true);
});
test('несбалансированная проводка отклоняется', () => expect(() => postEntry(bank, { day: 1, kind: 'x', memo: '', lines: [{ account: 'CASH', amount: BN(1) }] }, ctx)).toThrow(LedgerError));
test('прибыль = доходы − расходы за период', …);   // INC_FEES 3, EXP_OPEX 1 на дне 2 → profitBetween(1,2) = 2
test('cloneBank не влияет на оригинал; drainPending обнуляет pending', …);
```
- [ ] **Step 2: Run** → FAIL. **Step 3: Реализовать.** `postEntry` кладёт проводку в `bank.entries` и `bank.pending.entries`. `balanceSheet.profit` — доходы − расходы за всё время; `equity` — капитальные счета; `diff` = `assets − liabilities − equity − profit`.
- [ ] **Step 4: Run** → PASS. **Commit** `feat(banker): double-entry ledger and bank state`.

### Task 4: Сделки-обязательства: открытие, график, начисление, платёж

**Files:**
- Create: `banker/src/engine/deals.ts`, `pricing.ts`, `reconcile.ts`
- Test: `banker/tests/deals-liabilities.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
```ts
export function isInterestDay(day: Day, cfg: GameConfig): boolean;
export function nextInterestDay(onOrAfter: Day, cfg: GameConfig): Day;
export function openLiability(bank: BankState, ctx: GameContext, p: {
  kind: 'deposit_retail'|'deposit_corp'|'current_account'|'interbank_borrow'|'bond_issue'|'repo'|'emergency';
  amount: Decimal; rate: Decimal; startDay?: Day; termDays: number | null; counterpartyId?: string; fxUsd?: Decimal | null;
  interestMode?: InterestMode; meta?: Record<string, unknown> }): Deal;   // проводка Dr CASH / Cr счёт обязательства + график потоков
export function buildInterestFlows(deal: Deal, ctx: GameContext, horizonDay: Day): CashFlow[];   // накопленным итогом
export function accrueDeal(bank: BankState, ctx: GameContext, deal: Deal, day: Day): Decimal;     // проводит начисление за день, возвращает сумму
export function settleFlow(bank: BankState, ctx: GameContext, flow: CashFlow): void;              // платёж; interest = accrued − paid
export function projectedInterestFlow(deal: Deal, dueDay: Day, ctx: GameContext): Decimal;        // для календаря
export function liabilityAccount(kind: DealKind): AccountCode;  export function interestExpenseAccount(kind: DealKind): AccountCode;
// reconcile.ts
export function reconcile(bank: BankState): { ok: boolean; diffs: { account: AccountCode; ledger: Decimal; deals: Decimal }[] };
// pricing.ts
export function fundingQuote(bank: BankState, ctx: GameContext, instrument: string, termDays: number | null, fx: boolean): { rate: Decimal; limitLeftToday: Decimal };
```
Ставка = базовая по корзине срока + `market.baseShift` + `violationPremium × число нарушенных нормативов на последнем закрытии`.

- [ ] **Step 1: Падающие тесты** (тестовая конфигурация: ставка депозитов предприятий 0.16 плоская):
```ts
test('депозит 100 млрд на 21 день: график', () => {
  const d = openLiability(bank, ctx, { kind: 'deposit_corp', amount: BN(100), rate: D('0.16'), termDays: 21 });
  expect(d.maturityDay).toBe(21);
  const f = bank.flows.filter(x => x.dealId === d.id).sort((a, b) => a.dueDay - b.dueDay);
  expect(f.map(x => [x.kind, x.dueDay, x.amount.toFixed(2)])).toEqual([['principal', 21, '100000000000.00'], ['interest', 25, '920547945.21']]);
  expectBalanced(bank);
});
test('30 дней под 18%: два платежа процентов (25-го и 55-го) по накопленному итогу', () => {
  // flows interest: day 25 → 1232876712.33, day 55 → 246575342.46; сумма = interestForDays(100bn, .18, 30) = 1479452054.79
});
test('межбанк на 5 дней: проценты вместе с основной суммой в день 5', () => {/* interest 109589041.10 (50 млрд, 16%) */});
test('сумма начислений за срок == платёж процентов, копейка в копейку', () => {
  for (let day = 1; day <= 21; day++) accrueDeal(bank, ctx, d, day);
  expect(d.accrued.toFixed(2)).toBe('920547945.21');
  accrueDeal(bank, ctx, d, 22); expect(d.accrued.toFixed(2)).toBe('920547945.21'); // после срока не начисляется
});
test('платёж процентов 25-го: Dr ACCRUED_PAYABLE / Cr CASH, остаток начисленного = 0', …);
test('возврат основной суммы закрывает сделку: status repaid, счёт обязательств = 0', …);
test('текущий счёт без срока: потоки процентов в каждый день процентов до горизонта игры', …);
test('projectedInterestFlow == фактический платёж (без событий)', …);
```
- [ ] **Step 2: Run** → FAIL. **Step 3: Реализовать.** Накопленный итог: платёж k = `interestForDays(p, r, daysThroughPayEnd) − уже запланировано`. `settleFlow` для `interest` платит `deal.accrued − deal.paid`, обновляет `flow.amount` до фактического. Начисление: `accrual = interestForDays(p, r, k) − deal.accrued`, где `k = min(day, maturity) − startDay + 1`. `reconcile` сверяет счета с суммами сделок (вводится здесь, расширяется в Task 5).
- [ ] **Step 4: Run** → PASS. **Commit** `feat(banker): liability deals, schedules, accrual, settlement`.

### Task 5: Сделки-активы: кредиты, облигации, межбанковские размещения

**Files:**
- Create: `banker/src/engine/assets.ts`; Modify: `reconcile.ts`
- Test: `banker/tests/deals-assets.test.ts`

**Interfaces:**
- Produces:
```ts
export function expectedLoss(amount: Decimal, termDays: number, rating: string, collateral: string, cfg: GameConfig): Decimal; // amount × pdPerMonth × termDays/30 × lgd
export function openLoan(bank: BankState, ctx: GameContext, p: { borrowerId: string; loanType: string; amount: Decimal; rate: Decimal; termDays: number; collateral: string; paymentMode: InterestMode; rating: string }): Deal;
export function defaultLoan(bank: BankState, ctx: GameContext, deal: Deal): { lost: Decimal; recovered: Decimal };
export function prepayLoan(bank: BankState, ctx: GameContext, deal: Deal): void;
export function openInterbankLend(bank: BankState, ctx: GameContext, p: { counterpartyId: string; amount: Decimal; rate: Decimal; termDays: number }): Deal;
export function bondPrice(face: Decimal, yieldRate: Decimal, remainingDays: number): Decimal;   // round2(face / (1 + y × rem / 365))
export function govYield(ctx: GameContext, remainingDays: number): Decimal;
export function buyBond(bank: BankState, ctx: GameContext, face: Decimal, termDays: number): Deal;  // лот bond_holding
export function sellBond(bank: BankState, ctx: GameContext, lot: Deal, face: Decimal): { proceeds: Decimal };
export function markBonds(bank: BankState, ctx: GameContext, day: Day): Decimal;                   // переоценка лотов по текущей доходности → INC_BOND
export function freeBondFace(bank: BankState): Decimal;                                             // незаложенные облигации (номинал)
```
Облигация — бескупонная; погашение по номиналу в `maturityDay`; продажа с вычетом спреда `rates.bondSellSpread`.

- [ ] **Step 1: Падающие тесты** (конфиг: PD B = 0.01, LGD без обеспечения 0.6, комиссия 0):
```ts
test('ожидаемые потери: 100 млрд, B, 30 дней, без залога = 0,6 млрд', () => expect(expectedLoss(BN(100), 30, 'B', 'none', cfg).toFixed(2)).toBe('600000000.00'));
test('ожидаемые потери линейны по сроку: 15 дней → 0,3 млрд', …);
test('выдача кредита: Dr LOANS 100, Cr CASH 100; резерв Dr EXP_CREDIT_LOSS / Cr LOAN_LOSS_RESERVE 0,6; потоки: основной долг и проценты', …);
test('погашение возвращает резерв: после возврата LOAN_LOSS_RESERVE = 0, EXP_CREDIT_LOSS = 0', …);
test('дефолт: потеря 60% = 60 млрд, возврат 40 млрд деньгами; резерв 0,6 использован, расход 59,4; кредит списан', () => {
  const r = defaultLoan(bank, ctx, loan); expect(r.lost.toFixed(2)).toBe('60000000000.00'); expect(r.recovered.toFixed(2)).toBe('40000000000.00');
});
test('облигация: цена = face/(1+y*rem/365); покупка списывает деньги, лот хранится в BONDS по справедливой стоимости', …);
test('markBonds: рост доходности на 2 п.п. снижает стоимость, разница в INC_BOND', …);
test('продажа лота: деньги = цена × (1 − спред), остаток номинала уменьшается; заложенные облигации продать нельзя', …);
test('межбанковское размещение: проценты и основной долг в день возврата', …);
```
- [ ] **Step 2: Run** → FAIL. **Step 3: Реализовать**; `reconcile` дополняется счетами LOANS, INTERBANK_ASSET, BONDS, LOAN_LOSS_RESERVE (сумма `meta.provision`), ACCRUED_RECEIVABLE.
- [ ] **Step 4: Run** → PASS. **Commit** `feat(banker): loans, bonds, interbank placements`.

### Task 6: Календарь денег, прогноз остатка, кассовые разрывы

**Files:**
- Create: `banker/src/engine/calendar.ts`
- Test: `banker/tests/calendar.test.ts`

**Interfaces:**
- Produces:
```ts
export interface DayForecast { day: Day; opening: Decimal; inflows: CashFlow[]; outflows: CashFlow[]; net: Decimal; closing: Decimal; belowReserve: boolean }
export interface CashGap { startDay: Day; endDay: Day; maxShortfall: Decimal; shortfallByDay: { day: Day; shortfall: Decimal }[]; cause: string /* по-русски */ }
export function forecastCash(bank: BankState, ctx: GameContext, fromDay: Day, toDay: Day): DayForecast[];
export function findGaps(forecast: DayForecast[]): CashGap[];
export function calendarView(bank: BankState, ctx: GameContext, mode: 'day' | 'week' | 'month' | 'game', anchorDay?: Day): { days: DayForecast[]; gaps: CashGap[] };
export function gapMessage(gap: CashGap, ctx: GameContext): string;   // «ОПАСНОСТЬ! 21-го числа вашему банку не хватит 80,921 млрд сумов для возврата депозита»
```
Прогноз: открывающий остаток дня = деньги сейчас (операции дня уже проведены); за день сначала поступления, потом выплаты, остаток считается по нетто дня; `scheduled` потоки; процентные потоки — через `projectedInterestFlow`; расходы на содержание — потоки `opex` на последний день месяца по оценке `opexAnnualRate × активы × 30/365`.

- [ ] **Step 1: Падающие тесты:** (а) пустой банк — пустой прогноз без ошибок; (б) один исходящий поток 30 млрд при деньгах 10 млрд → разрыв: `startDay`, `maxShortfall` = 20 млрд; (в) поступление в тот же день гасит часть; (г) режимы `day/week/month/game` возвращают диапазоны 1/7/30/«до конца игры» дней; (д) `gapMessage` дословно: `ОПАСНОСТЬ! 21-го числа вашему банку не хватит 50 млрд сумов для возврата депозита.` (причина = вид самого крупного платежа дня); (е) `belowReserve` истинно, когда остаток меньше обязательных резервов.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): money calendar, cash forecast, gap detection`.

### Task 7: Нормативы, нарушения, штрафы

**Files:**
- Create: `banker/src/engine/norms.ts`
- Test: `banker/tests/norms.test.ts`

**Interfaces:**
- Produces:
```ts
export type NormKey = 'reserve' | 'car' | 'lcr' | 'nsfr' | 'hqla' | 'large_exposure';
export interface NormResult { key: NormKey; label: string; value: Decimal | null; limit: Decimal; direction: 'min' | 'max'; ok: boolean; shortfall: Decimal; mode: 'allow' | 'forbid'; message: string }
export function computeNorms(bank: BankState, ctx: GameContext, day?: Day): NormResult[];
export function requiredReserves(bank: BankState, ctx: GameContext): Decimal;
export function highLiquidAssets(bank: BankState, ctx: GameContext): Decimal;     // деньги + незаложенные гособлигации
export function penaltyFor(r: NormResult, cfg: GameConfig): Decimal;               // fixed + pct × shortfall
export function snapshot(bank: BankState, ctx: GameContext): Snapshot;             // cash, freeCash, reserveRequired, hqla, monthProfit, norms
export function normImpact(before: NormResult[], after: NormResult[], cfg: GameConfig): { key: NormKey; before: Decimal | null; after: Decimal | null; violated: boolean; newViolation: boolean; finePerDay: Decimal }[];
```
`value = null` означает «не применимо» (знаменатель 0) и считается выполненным.

- [ ] **Step 1: Падающие тесты** (проводки напрямую): (а) депозиты населения 1000 млрд, деньги 30 млрд, ничего больше → резерв требует 40 млрд, нарушение 10 млрд, штраф `0.5 + 0.02×10 = 0,7 млрд`; (б) капитал 100, RWA 1000 (кредиты B с весом 1.0) → CAR 10%, нарушение 20 млрд (`12%×1000 − 100`), штраф 0,9 млрд; (в) **пустой банк**: все значения `null`/выполнены, никаких `NaN` и исключений; (г) LCR берёт оттоки из календаря на 30 дней вперёд (поступления учитываются на 50%, не более 75% оттоков, текущие счета — 10% убегающих); (д) крупный риск: заёмщик с 30 млрд при капитале 100 → превышение 5 млрд; (е) `mode: 'forbid'` попадает в результат; (ж) `normImpact` помечает `newViolation` только для нарушений, которых не было до операции; (з) валютный депозит (`fxUsd ≠ null`) 100 млрд даёт обязательный резерв 7 млрд, сумовой — 4 млрд.
- [ ] **Step 2–4:** Run → FAIL → реализовать (веса риска и коэффициенты NSFR — из `config`) → PASS. **Commit** `feat(banker): regulatory norms and penalties`.

### Task 8: Операции привлечения: предпросмотр, применение, хэш условий

**Files:**
- Create: `banker/src/engine/operations.ts`; Modify: `ru.ts`
- Test: `banker/tests/operations-raise.test.ts`

**Interfaces:**
- Produces:
```ts
export interface OperationPreview { ok: boolean; blockers: Blocker[]; warnings: Warning[]; headline: string;
  terms: { amount: Decimal; rate: Decimal | null; termDays: number | null; startDay: Day; maturityDay: Day | null; totalInterest: Decimal; interestDays: Day[]; principalDay: Day | null };
  flows: { day: Day; direction: 'in' | 'out'; amount: Decimal; memo: string }[];
  before: Snapshot; after: Snapshot; normImpact: ReturnType<typeof normImpact>;
  profit: { thisMonth: Decimal; untilMaturity: Decimal }; loan: LoanAssessment | null; termsHash: string }
export function previewOperation(bank: BankState, ctx: GameContext, input: OperationInput): OperationPreview;   // работает на cloneBank
export function applyOperation(bank: BankState, ctx: GameContext, input: OperationInput, opts?: { expectedHash?: string }):
  { ok: true; preview: OperationPreview } | { ok: false; blockers: Blocker[] };                                // при ok:false банк не меняется
export function validateOperation(bank: BankState, ctx: GameContext, input: OperationInput): Blocker[];
```
Поддерживает `raise` (при `fx: true` сделка хранит `fxUsd = amount / ctx.fxRate`, резерв 7%), `repo`, `capital`, `extend_deposit` (остальные типы — Task 9); `loan` в `OperationPreview` — `LoanAssessment | null` (тип из Task 2). `applyOperation` = `validateOperation` + тот же код, что `previewOperation`; при `expectedHash` ≠ новому хэшу → блокер `terms_changed`. Хэш: sha256 от `{type, amount, rate, termDays, startDay, flows}`.

- [ ] **Step 1: Падающие тесты:**
```ts
test('пример ТЗ: привлечь 200 млрд на 30 дней под 18%', () => {
  const p = previewOperation(bank, ctx, { type: 'raise', instrument: 'deposit_corp', amount: BN(200), termDays: 30 });  // тестовая ставка 0.18
  expect(p.headline).toContain('Вы привлечёте 200 млрд сумов на 30 дней под 18% годовых.');
  expect(p.headline).toContain('Проценты составят 2,959 млрд сумов.');
  expect(p.headline).toContain('Возврат основной суммы — 30-го числа.');
  expect(p.terms.totalInterest.toFixed(2)).toBe('2958904109.59');
  expect(bank.entries.length).toBe(entriesBefore);          // предпросмотр ничего не меняет
});
test('предпросмотр показывает до/после: деньги +200 млрд, обязательные резервы +8 млрд (4%)', …);
test('применение пишет проводки, сделку и потоки; повторный расчёт даёт тот же хэш', …);
test('РЕПО: нужна свободная облигация на amount/(1−дисконт); недостаточно → блокер no_collateral; заложенные лоты не входят в freeBondFace', …);
test('капитал акционеров: увеличивает CAPITAL_PAID, не считается прибылью; сверх лимита → блокер capital_limit', …);
test('продление депозита: новый поток основной суммы, ставка = старая + надбавка; доступно только для возвращаемого депозита', …);
test('Review 1: плохие суммы → blockers, без исключений', () => {
  for (const amount of [D(0), D(-1), D('1.005')]) expect(previewOperation(bank, ctx, { type: 'raise', instrument: 'deposit_retail', amount, termDays: 30 }).blockers[0].code).toBe('bad_amount');
});
test('Review 2: игра не запущена/на паузе/завершена/банк с отозванной лицензией → blockers', () => {
  for (const status of ['draft', 'paused', 'finished'] as const) expect(applyOperation(bank, { ...ctx, status }, raiseInput)).toMatchObject({ ok: false, blockers: [{ code: 'game_not_running' }] });
  bank.status = 'revoked'; expect(validateOperation(bank, ctx, raiseInput)[0].code).toBe('bank_revoked');
});
test('Review 4: ставка изменилась после просмотра → terms_changed, банк не изменён', () => {
  const p = previewOperation(bank, ctx, raiseInput); ctx.market.baseShift = D('0.01');
  expect(applyOperation(bank, ctx, raiseInput, { expectedHash: p.termsHash })).toMatchObject({ ok: false, blockers: [{ code: 'terms_changed' }] });
});
test('дневной лимит привлечения: сверх лимита → блокер daily_limit', …);
```
- [ ] **Step 2: Run** → FAIL. **Step 3: Реализовать**; тексты — в `ru.ts` (функции `headlineRaise`, `blockerMessages`). Предупреждение «после операции возникнет кассовый разрыв» берётся из `findGaps` до/после; нарушения — из `normImpact` (текст дословно по образцу ТЗ: «Внимание! После операции норматив LCR снизится до 92%. Возможный штраф — 3 млрд сумов. …Также существует риск внеплановой проверки»). Норматив с `mode: 'forbid'`, который нарушился бы, → блокер.
- [ ] **Step 4: Run** → PASS. **Commit** `feat(banker): raise operations with preview and terms hash`.

### Task 9: Операции кредитования и облигаций

**Files:**
- Modify: `banker/src/engine/operations.ts`, `ru.ts`, `types.ts` (`LoanAssessment`)
- Test: `banker/tests/operations-lend.test.ts`

**Interfaces:**
- Produces: `interface LoanAssessment { expectedIncome: Decimal; fee: Decimal; expectedLoss: Decimal; reserve: Decimal; netExpected: Decimal; fundingCost: Decimal; netAfterFunding: Decimal; maxBorrowerRate: Decimal; verdict: 'good' | 'risky' | 'bad'; reasons: string[]; schedule: { day: Day; kind: 'interest' | 'principal'; amount: Decimal }[] }`; `applyOperation`/`previewOperation` понимают `loan`, `bond_buy`, `bond_sell`, `accept_offer`.
- Правила: заёмщик отказывается, если `rate > maxBorrowerRate` (блокер `rate_too_high`, в сообщении названа рыночная ставка); сумма ≤ остаток спроса заёмщика `demandLimit − borrowerUsage` (блокер `borrower_demand`); обеспечение должно входить в `borrower.collaterals` и в `loanTypes[x].collaterals`; срок ≤ `loanTypes[x].maxDays`; деньги ≥ суммы (блокер `no_cash`). `fundingCost` = сумма × средневзвешенная ставка обязательств × срок/365.

- [ ] **Step 1: Падающие тесты:** (а) чистая ожидаемая прибыль = `проценты + комиссия − ожидаемые потери`, каждая часть сверяется независимой формулой на `Decimal`; (б) заёмщик D без залога → `verdict: 'bad'` (ожидаемый убыток), объяснение в `reasons` по-русски; заёмщик B по рыночной ставке → `good`; (в) `rate_too_high`, `borrower_demand`, `no_cash`, `collateral_not_allowed`; (г) крупный риск > 25% капитала при `mode: 'allow'` — предупреждение с оценкой штрафа, при `forbid` — блокер; (д) график платежей совпадает с `bank.flows` после применения; (е) `bond_buy` → лот, `bond_sell` → деньги = цена × (1 − спред); (ж) тот же `termsHash` при повторном предпросмотре.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): loan and bond operations`.

### Task 10: Варианты решения кассового разрыва и прогноз прибыли

**Files:**
- Create: `banker/src/engine/options.ts`, `banker/src/engine/pnl.ts` (функция `projectProfit` здесь, остальное — Task 13)
- Test: `banker/tests/options.test.ts`

**Interfaces:**
- Produces:
```ts
export interface GapOption { kind: 'interbank' | 'repo' | 'sell_bonds' | 'extend_deposit' | 'cut_lending'; title: string; available: boolean; unavailableReason?: string;
  cost: Decimal; rate: Decimal | null; termDays: number; amount: Decimal; approximate: boolean; executable: boolean; input: OperationInput | null; profitAfter: Decimal; cheapest: boolean }
export function solveGap(bank: BankState, ctx: GameContext, gap: CashGap, quotes: { interbankBestRate: Decimal | null }): { need: Decimal; borrowDays: number; repayDay: Day | null; options: GapOption[] };
export function projectProfit(bank: BankState, ctx: GameContext, untilDay: Day): Decimal;   // прибыль к дню N: накопленная + будущие начисления сделок − оценка расходов
```
Алгоритм по дизайну §9: `G` = первый день разрыва; `R` = первый день > `G`, где остаток прогноза без заимствования ≥ процентов заимствования; `X` = наибольшая нехватка за `G…R−1`; `n = R − G + 1`. Стоимости: межбанк `X×(ставка лучшей заявки | ориентир+спред)×n/365` (`approximate` = нет живых заявок), РЕПО `X×repoRate×n/365` (нужна свободная облигация на `X/(1−дисконт)`), продажа облигаций `X×bondSellSpread + X×govYield×n/365`, продление `X×(ставка депозита + надбавка)×n/365` (только если разрыв вызван возвратом депозита), «придержать деньги» `X×чистая доходность кредитов×(G − сегодня)/365` (`executable: false`, `input: null`). `cheapest` — минимум среди `available && executable`.

- [ ] **Step 1: Падающие тесты** (конфиг: межбанк-ориентир 0.16, спред 0.01, РЕПО 0.15 и дисконт 0.05, надбавка за продление 0.015, спред продажи 0.002, доходность облигаций 0.155): разрыв `G=21`, `X=80 920 547 945,21`, `R=26`, `n=6`; для каждого варианта стоимость сверяется `X × rate × 6 / 365` на `Decimal`; РЕПО самый дешёвый; вариант недоступен при нехватке облигаций (`unavailableReason`); нет разрыва → пустой список.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): cash gap solutions and profit projection`.

### Task 11: Закрытие дня

**Files:**
- Create: `banker/src/engine/day.ts`, `rng.ts`
- Test: `banker/tests/day-close.test.ts`

**Interfaces:**
- Produces:
```ts
export interface DayCloseResult { day: Day; accrued: Decimal; paidIn: Decimal; paidOut: Decimal; emergencyDrawn: Decimal; fines: Decimal; violations: Violation[]; revoked: boolean }
export function closeDayForBank(bank: BankState, ctx: GameContext): DayCloseResult;   // идемпотентно: ctx.day <= bank.lastClosedDay → ничего не делает
export function rand01(seed: number, day: Day, key: string): number;                    // детерминированный ГСЧ (mulberry32 от хэша) // float-ok
```
Порядок строго по дизайну §6.6: начисление (в т. ч. `markBonds` и опекс) → плановые платежи (поступления, потом выплаты) → аварийный кредит при `cash < 0` (штраф 1% только на «новый» долг, не на переходящий) → нормативы и штрафы (`Violation`, проводка `EXP_FINES`, запись) → повторная проверка денег (штраф сам может уйти в минус → аварийный кредит без штрафа) → счётчики `emergencyStreak`, `lowCarStreak` → `lastClosedDay = day`. Аварийная сделка: `startDay = day + 1`, `maturityDay = day + 1`, `at_maturity`, ставка 0.30; на следующем закрытии либо гасится, либо переоформляется. Лицензия — вызов из Task 12.

- [ ] **Step 1: Падающие тесты:**
```ts
test('плановые платежи дня проводятся нетто; поступления до выплат', …);
test('нехватка 20 млрд: аварийный кредит 20 млрд, штраф 0,2 млрд (1%), деньги = 0 после штрафа через второй займ 0,2 млрд без штрафа', () => {
  expect(balanceOf(bank, 'CASH').isZero()).toBe(true);
  expect(balanceOf(bank, 'EMERGENCY').toFixed(2)).toBe('20200000000.00');
});
test('аварийный кредит гасится на следующий день из поступлений вместе с процентами 30%×1/365', …);
test('Review 5: повторный вызов за тот же день ничего не меняет', () => {
  closeDayForBank(bank, ctx); const snap = JSON.stringify(balanceSheet(bank)); closeDayForBank(bank, ctx);
  expect(JSON.stringify(balanceSheet(bank))).toBe(snap);
});
test('опекс начисляется ежедневно и выплачивается в последний день месяца', …);
test('нарушение норматива: Violation + штраф в EXP_FINES + новость; если нарушений нет — ничего', …);
test('emergencyStreak растёт каждый день с непогашенным аварийным кредитом и сбрасывается при погашении', …);
test('тридцать закрытых дней подряд: баланс сходится после каждого (expectBalanced)', …);
```
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): day close pipeline`.

### Task 12: Лицензия и межбанковские последствия

**Files:**
- Create: `banker/src/engine/license.ts`; Modify: `day.ts`
- Test: `banker/tests/license.test.ts`

**Interfaces:**
- Produces: `export function checkLicense(bank: BankState, ctx: GameContext): { revoke: boolean; reason: string | null }`; `export function revokeLicense(all: BankState[], bank: BankState, ctx: GameContext): void` (мутирует кредиторов — поэтому принимает все банки игры).
- Правила: капитал ≤ 0; или `lowCarStreak ≥ license.carDays`; или `emergencyStreak ≥ license.emergencyDays`. После отзыва: `status = 'revoked'`, `revokedDay`, сделки банка закрываются, потоки отменяются, его заявки снимаются; кредиторы-банки по межбанковским займам получают деньги `recoveryRate × основной долг`, остальное списывается через `EXP_CREDIT_LOSS` (начисленные проценты списываются целиком); новость всем.

- [ ] **Step 1: Падающие тесты:** три условия отзыва по отдельности; кредитор: займ 40 млрд, recovery 50% → +20 млрд денег, убыток 20 млрд + проценты; отозванный банк пропускается закрытием дня (но снимок пишется) и не может проводить операции (Task 8 `bank_revoked`); `expectBalanced` у всех банков.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): license revocation and counterparty losses`.

### Task 13: Прибыль, «Сколько я зарабатываю», панель показателей

**Files:**
- Modify: `banker/src/engine/pnl.ts`; Create: `banker/src/engine/dashboard.ts`
- Test: `banker/tests/pnl.test.ts`

**Interfaces:**
- Produces:
```ts
export interface EarningLine { key: string; label: string; received: Decimal; accruedUnpaid: Decimal; expected: Decimal }  // три колонки из дизайна §12
export interface EarningsReport { income: EarningLine[]; expenses: EarningLine[]; grossInterestProfit: Decimal; netInterestProfit: Decimal; netProfit: Decimal;
  monthProfit: Decimal; roa: Decimal | null; roe: Decimal | null; nim: Decimal | null; todayProfit: Decimal; traffic: 'green' | 'yellow' | 'red' }
export function earningsReport(bank: BankState, ctx: GameContext): EarningsReport;
export interface Kpi { key: string; label: string; value: Decimal; status: 'green' | 'yellow' | 'red'; help: string /* ключ глоссария */ }
export function dashboard(bank: BankState, ctx: GameContext): { kpis: Kpi[]; upcoming: CashFlow[]; alerts: Warning[]; threeAnswers: { money: string; earned: string; problems: string } };
```
`received` = оплаченные проценты (деньгами); `accruedUnpaid` = `accrued − paid` по действующим сделкам; `expected` = проценты до срока действующих сделок минус уже начисленные. ROA/ROE/NIM — годовые: `прибыль × 365 / прошедшие дни / средние активы|капитал|процентные активы` (среднее по снимкам дней, при их отсутствии — по текущему значению); `null` при нулевом знаменателе. KPI из дизайна §15: общие деньги, свободные деньги, капитал, депозиты, выданные кредиты, прибыль за месяц, прибыль за игру, предстоящие выплаты (7 дней), число нарушенных нормативов.

- [ ] **Step 1: Падающие тесты:** начисленный, но не выплаченный процент **не** попадает в `received`; три колонки сходятся: `received + accruedUnpaid + expected` = полные проценты сделок; ROA на примере «прибыль 1 млрд за 10 дней, средние активы 1000 млрд» = `0.0365`; пустой банк → `null`, без `NaN`; светофор KPI меняется при нарушении норматива.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): earnings report and dashboard KPIs`.

### Task 14: Риски

**Files:**
- Create: `banker/src/engine/risks.ts`
- Test: `banker/tests/risks.test.ts`

**Interfaces:**
- Produces:
```ts
export interface RiskAssessment { key: 'liquidity' | 'credit' | 'interest' | 'fx' | 'concentration'; title: string; level: 'low' | 'medium' | 'high';
  damage: Decimal; damagePctOfCapital: Decimal | null; cause: string; solutions: { label: string; action: string /* ключ экрана/операции */ }[] }
export function assessRisks(bank: BankState, ctx: GameContext): RiskAssessment[];   // всегда 5 элементов
```
Дизайн §11: ликвидность — наименьший остаток за 30 дней, дни с разрывом; кредитный — ожидаемые потери + потеря крупнейшего слабого заёмщика; процентный — сдвиг +2 п.п. (переоценка облигаций и удорожание рефинансирования); валютный — открытая позиция × 10%; концентрация — доля трёх крупнейших заёмщиков (уровни из `riskThresholds`: high ≥ 30%, medium ≥ 20%).

- [ ] **Step 1: Падающие тесты:** пример ТЗ — три заёмщика = 35% портфеля → `level: 'high'`, текст причины содержит «35%»; без кредитов — все пять рисков `low`, без исключений; разрыв в календаре → ликвидность `high` и `damage` равен максимальной нехватке; открытая валютная позиция 10 млрд → ущерб 1 млрд; процентный риск растёт с долей облигаций.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): risk assessment`.

### Task 15: События администратора и предложения

**Files:**
- Create: `banker/src/engine/events.ts`
- Test: `banker/tests/events.test.ts`

**Interfaces:**
- Produces:
```ts
export type GameEvent =
  | { type: 'mass_withdrawal'; share: Decimal; bankIds: string[] }
  | { type: 'borrower_default'; borrowerId: string }
  | { type: 'crisis'; severity: 1 | 2 | 3 }
  | { type: 'rate_hike'; deltaRate: Decimal }
  | { type: 'fx_change'; newRate: Decimal }
  | { type: 'big_depositor'; bankId: string; amount: Decimal; termDays: number; rate: Decimal; expiresDay: Day }
  | { type: 'early_repayment'; borrowerId: string; bankIds?: string[] }
  | { type: 'inspection'; bankIds: string[] };
export function applyEvent(banks: BankState[], ctx: GameContext, ev: GameEvent): { news: NewsItem[]; ctx: GameContext }; // ctx — с обновлёнными market/fxRate/borrowers
export function autoInspection(bank: BankState, ctx: GameContext): boolean;   // rand01 + inspection.autoProbability, при ≥ minViolations
```
- [ ] **Step 1: Падающие тесты:** (а) `mass_withdrawal` 10% при депозите 100 млрд: остаток 90, выплачено 10 + начисленные проценты на эту часть, потоки пересобраны (сумма будущих процентов по формуле от 90), возможен разрыв; (б) `borrower_default` для кредита 100 млрд (LGD 0,6, резерв 0,6) → убыток 60 млрд, возврат 40 млрд, затронуты все банки с кредитами этому заёмщику; (в) `rate_hike +0.02` → `ctx.market.baseShift` +0.02, облигации переоценены вниз, действующие сделки не изменились; (г) `fx_change` 12 000 → 12 600 по валютному депозиту 1 000 000 USD: обязательство 12 → 12,6 млрд, убыток 0,6 млрд в `FX_RESULT`; (д) `big_depositor` создаёт `Offer`, `accept_offer` проводит депозит по оговорённой ставке, после `expiresDay` предложение недоступно; (е) `early_repayment`: деньги получены, проценты начислены до дня, поток отменён, резерв возвращён; (ж) `inspection`: штрафы по текущим нарушениям ×2 и запись; (з) `crisis` ухудшает рейтинг части заёмщиков на ступень и поднимает ставки; (и) во всех случаях `expectBalanced` и новости на русском.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): admin events and offers`.

### Task 16: Межбанковский рынок (движок)

**Files:**
- Create: `banker/src/engine/market.ts`
- Test: `banker/tests/market.test.ts`

**Interfaces:**
- Produces:
```ts
export interface MarketOrder { id: string; gameId: string; bankId: string; side: 'offer' | 'request'; amount: Decimal; remaining: Decimal; rate: Decimal; termDays: number; status: 'open' | 'filled' | 'cancelled'; createdDay: Day }
export function validateOrder(bank: BankState, ctx: GameContext, o: { side: 'offer' | 'request'; amount: Decimal; rate: Decimal; termDays: number }): Blocker[];
export function acceptOrder(order: MarketOrder, taker: BankState, owner: BankState, ctx: GameContext, amount: Decimal): { ok: true; order: MarketOrder } | { ok: false; blockers: Blocker[] };
export function bestRate(orders: MarketOrder[], side: 'offer' | 'request', termDays: number): Decimal | null;
export function reliability(bank: BankState, ctx: GameContext): 'green' | 'yellow' | 'red';
```
`offer` = владелец даёт в долг (кредитор — владелец, заёмщик — принимающий), `request` = владелец просит деньги. Минимальный лот 1 млрд (меньший остаток закрывает заявку целиком). Принятие: проверка денег кредитора, срока ≤ 30 дней, лимитов, `taker ≠ owner`, обоим банкам `status active`; зеркальные сделки (`interbank_lend` / `interbank_borrow`), проценты и основной долг в день возврата.

- [ ] **Step 1: Падающие тесты:** (а) полное принятие: деньги кредитора −amount, заёмщика +amount, потоки зеркальны, `expectBalanced` у обоих; (б) частичное: остаток заявки уменьшается, статус остаётся `open`; (в) своё предложение принять нельзя; (г) нет денег у кредитора → блокер; (д) лот меньше 1 млрд отклоняется; (е) отозванный банк не может ни размещать, ни принимать; (ж) `bestRate` и `reliability` по числу нарушений (0 → green, 1 → yellow, ≥2 → red).
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): interbank market engine`.

### Task 17: Стартовый банк и каталог заёмщиков

**Files:**
- Create: `banker/src/engine/seed.ts`
- Test: `banker/tests/seed.test.ts`

**Interfaces:**
- Produces: `export function defaultBorrowers(): Borrower[]` (≈ 16, `Borrower { id; name; sector; rating: 'A'|'B'|'C'|'D'; demandLimit: Decimal; collaterals: string[]; loanTypes: string[]; maxRateBase: Decimal }`); `export function createInitialBank(ctx: GameContext, p: { id: string; name: string; variant?: number }): BankState` — стартовый баланс **через те же функции проводок и сделок**; `export function maxBorrowerRate(b: Borrower, ctx: GameContext): Decimal` (база по рейтингу + `market.baseShift`, меньше при кризисе).
- Ориентир (дизайн §18): активы ≈ 1 000 млрд, капитал ≈ 130 млрд; депозиты населения/предприятий/текущие счета с разными сроками (10–60 дней), кредиты 5–8 заёмщикам, гособлигации, остаток — деньги.

- [ ] **Step 1: Падающие тесты:** (а) баланс сходится, `reconcile` ок; (б) **все нормативы выполнены с запасом ≥ 10%** для каждого `variant` 0…4 (для `min`-нормативов `value ≥ limit × 1.10`, для `max` — `value ≤ limit × 0.9`); (в) в календаре на дни 1–30 не менее 8 потоков, есть и поступления, и выплаты; (г) рыночный кредит B-заёмщику по `maxBorrowerRate` даёт `netExpected > 0`, кредит D без залога — `< 0` (калибровка PD/LGD из дизайна §18); (д) у каждого заёмщика `demandLimit > 0`, рейтинги представлены все четыре.
- [ ] **Step 2–4:** Run → FAIL → реализовать, подобрать числа до зелёных тестов → PASS. **Commit** `feat(banker): initial bank and borrower catalog`.

### Task 18: Главный сценарий (обязательный тест из ТЗ)

**Files:**
- Test: `banker/tests/scenario-deposit21.test.ts`

**Interfaces:** Consumes всё вышеперечисленное.

- [ ] **Step 1: Написать тест** (тестовый конфиг: ставка депозитов предприятий 0.16, комиссия 0, опекс 0; межбанк-ориентир 0.16 + спред 0.01 = 0.17; РЕПО 0.15 / дисконт 0.05; надбавка продления 0.015; спред продажи 0.002; доходность гособлигаций 0.155; банк: деньги 20 млрд, облигации номиналом 90 млрд). Шаги и проверки:
```ts
// день 1
applyOperation(bank, ctx, { type: 'raise', instrument: 'deposit_corp', amount: BN(100), termDays: 21 });
applyOperation(bank, ctx, { type: 'loan', loanType: 'corporate', borrowerId, amount: BN(100), rate: D('0.22'), termDays: 26, collateral: 'none', paymentMode: 'at_maturity' });
const gaps = findGaps(forecastCash(bank, ctx, 1, 30));
expect(gaps[0].startDay).toBe(21);                                        // разрыв найден заранее, в день 1
expect(gaps[0].maxShortfall.toFixed(2)).toBe('80920547945.21');          // 100 − 20 + проценты 25-го
expect(gapMessage(gaps[0], ctx)).toContain('21-го числа');
const sol = solveGap(bank, ctx, gaps[0], { interbankBestRate: null });
expect(sol.repayDay).toBe(26); expect(sol.borrowDays).toBe(6);
for (const o of sol.options.filter(o => o.executable)) expect(o.cost.eq(round2(X.times(o.rate!).times(6).div(365)))).toBe(true);  // независимый расчёт (sell_bonds: спред + доходность)
expect(sol.options.find(o => o.cheapest)!.kind).toBe('repo');
expect(bank.deals.filter(d => d.kind === 'repo')).toHaveLength(0);       // без подтверждения ничего не проведено
// подтверждение игрока (день 21, утром): РЕПО на X на 6 дней
// закрыть дни 1…30 через closeDayForBank
expect(balanceOf(bank, 'EMERGENCY').isZero()).toBe(true);                // аварийного кредита не было
// итоговая прибыль цепочки
expect(profitFromCore.eq(loanInterest.minus(depositInterest).minus(repoCost))).toBe(true);  // loanInterest = 100bn×0.22×26/365 = 1567123287.67; depositInterest = 920547945.21; repoCost = round2(X×0.15×6/365)
expectBalanced(bank);
```
`profitFromCore` — сумма проводок `INC_LOAN_INTEREST − EXP_DEPOSIT_INTEREST − EXP_REPO` (прибыль по облигациям проверяется отдельно: итоговый `INC_BOND` равен разности справедливой стоимости облигаций на день 30 и день 1 по независимой формуле `bondPrice`).
- [ ] **Step 2: Run** → изначально FAIL там, где не хватает связок; чинить код, не тест. **Step 3: Run** `npx vitest run` → PASS. **Commit** `test(banker): headline cash-gap scenario from the spec`.

### Task 19: Инварианты на случайных последовательностях

**Files:**
- Test: `banker/tests/invariants.fuzz.test.ts`

- [ ] **Step 1: Написать тест:** 3 банка (`createInitialBank`), фиксированные зёрна `[1, 2, 3, 42, 2026]`; 30 дней; в каждый день каждый банк делает 0–3 случайных операции из допустимых (привлечь, кредит, облигации, межбанк, РЕПО), случайные события на дни 8, 15, 22; случайность — `rand01`. После **каждой операции**: `balanceSheet.diff = 0`, `reconcile.ok`, деньги ≥ 0. После **каждого закрытия дня**: то же + все `interest`-потоки со статусом `paid` имеют `amount == (дельта paid)`; для закрытых сделок `accrued == paid`; `Σ accrued − Σ paid` по действующим сделкам равен `ACCRUED_*` (по знаку); число банков с `status: 'active'` не растёт.
- [ ] **Step 2: Run** `npx vitest run tests/invariants.fuzz.test.ts` → при падении найти причину в коде (не ослаблять инварианты). → PASS. **Commit** `test(banker): seeded invariant fuzz across banks and events`. **Push:** `git push origin claude/banker-simulator-website-c0zfir`.

### Task 20: Схема базы и локальный Postgres для тестов

**Files:**
- Create: `banker/db/schema.sql`, `banker/scripts/test-db.sh`, `banker/tests/db/setup.ts`
- Test: `banker/tests/db/schema.test.ts`

**Interfaces:**
- Produces: `scripts/test-db.sh start|stop|url` — поднимает временный кластер PG16 в `/tmp/banker-pg` от пользователя `postgres` (`runuser -u postgres`), порт 54329, печатает `postgres://postgres@127.0.0.1:54329/banker_test`; `tests/db/setup.ts`: `export async function freshDb(): Promise<Sql>` (создаёт чистую схему из `schema.sql` перед каждым файлом тестов).
- Схема (дизайн §16): `banker.games, banks, borrowers, entries, entry_lines, deals, cash_flows, operations (unique bank_id+idempotency_key), market_orders, offers, violations, day_closings (unique game_id+day), day_snapshots, news, events, settings_log`; все денежные колонки `numeric(24,2)`; `ALTER TABLE … ENABLE ROW LEVEL SECURITY` на каждой; **deferred constraint trigger**, проверяющий `sum(entry_lines.amount) = 0` на проводку; `CREATE SCHEMA IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS` — файл запускается повторно без ошибок.

- [ ] **Step 1: Падающие тесты** (`schema.test.ts`, `TEST_DATABASE_URL`): (а) `schema.sql` применяется дважды; (б) вставка проводки с суммой строк ≠ 0 падает при `COMMIT`; (в) дубль `(bank_id, idempotency_key)` отклоняется; (г) дубль `(game_id, day)` в `day_closings` отклоняется; (д) у всех таблиц схемы включён RLS (`pg_class.relrowsecurity`); (е) роль `anon`, если существует, не видит строк (пропускается при отсутствии роли).
- [ ] **Step 2: Run** `scripts/test-db.sh start && TEST_DATABASE_URL=$(scripts/test-db.sh url) npx vitest run tests/db/schema.test.ts` → FAIL. **Step 3: Реализовать** схему и скрипт. **Step 4: Run** → PASS. **Commit** `feat(banker): database schema and local test Postgres`.

### Task 21: Сохранение состояния и операции в транзакции

**Files:**
- Create: `banker/src/server/db.ts`, `persistence.ts`, `service.ts`
- Test: `banker/tests/db/operations.test.ts`

**Interfaces:**
- Produces:
```ts
export function createSql(url: string): Sql;                               // postgres(url, { max: 1 в serverless, prepare: false })
export async function loadGame(tx: Sql, gameId: string): Promise<GameContext>;        // + borrowerUsage по всем банкам игры
export async function loadBank(tx: Sql, bankId: string, opts?: { lock?: boolean }): Promise<BankState>;   // lock → SELECT … FOR UPDATE
export async function saveBank(tx: Sql, bank: BankState): Promise<void>;               // drainPending → INSERT/UPDATE
export async function createGame(sql: Sql, p: { name: string; totalDays?: number; config?: Partial<GameConfig>; seed?: number }): Promise<{ gameId: string }>;
export async function addBank(sql: Sql, gameId: string, p: { name: string; passwordHash: string }): Promise<{ bankId: string }>;  // стартовый баланс через createInitialBank
export async function previewOp(sql: Sql, bankId: string, input: OperationInput): Promise<OperationPreview>;
export async function commitOp(sql: Sql, a: { bankId: string; idempotencyKey: string; input: OperationInput; expectedHash?: string }):
  Promise<{ status: 'applied' | 'replayed'; preview: OperationPreview } | { status: 'rejected'; blockers: Blocker[] }>;
```
`commitOp`: одна транзакция; сначала блокировка игры `FOR SHARE`, затем банка `FOR UPDATE`; при существующем `(bank_id, idempotency_key)` возвращает сохранённый результат (`replayed`), не выполняя повторно.

- [ ] **Step 1: Падающие тесты:** (а) создать игру и 2 банка → `loadBank` даёт тот же баланс, что `createInitialBank` на тех же данных; (б) `commitOp` применяет операцию: строки в `entries/entry_lines/deals/cash_flows/operations` на месте, баланс сходится; (в) **идемпотентность:** тот же `idempotencyKey` дважды → вторая `replayed`, в БД одна сделка; (г) **Review 4:** `expectedHash` от старых условий после смены `games.market` → `rejected` `terms_changed`, в БД ничего не добавилось; (д) отклонённая операция (нет денег) не оставляет следов и не занимает ключ; (е) два параллельных `commitOp` на один банк (`Promise.all`) с суммами, которые вместе превышают деньги → ровно одна `applied`, деньги ≥ 0.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): transactional persistence and idempotent operations`.

### Task 22: Управление игрой: закрытие дней, раунд, баланс

**Files:**
- Modify: `banker/src/server/service.ts`
- Test: `banker/tests/db/game-control.test.ts`

**Interfaces:**
- Produces:
```ts
export async function startGame(sql: Sql, gameId: string): Promise<void>;                      // draft → running, day = 1
export async function setPaused(sql: Sql, gameId: string, paused: boolean): Promise<void>;
export async function closeDay(sql: Sql, gameId: string, expectedDay?: number): Promise<{ closedDay: number; results: Record<string, DayCloseResult> }>;
export async function advanceToDay(sql: Sql, gameId: string, targetDay: number): Promise<{ closedDays: number[] }>;   // по очереди, каждый день своей транзакцией
export async function verifyRoundBalance(sql: Sql, gameId: string): Promise<{ ok: boolean; banks: { bankId: string; diff: Decimal; subledgerDiffs: unknown[] }[] }>;
export async function closeRound(sql: Sql, gameId: string): Promise<{ ranking: { bankId: string; name: string; netProfit: Decimal; status: string }[] }>;  // бросает RoundBalanceError, если не сходится
```
`closeDay`: блокировка игры `FOR UPDATE`; `expectedDay` ≠ `games.current_day` → ошибка `StaleDay`; вставка в `day_closings` (уникальна); обработка всех банков в порядке id (+ `revokeLicense`, автопроверки, снимки `day_snapshots`); `current_day += 1`; после последнего дня раунда статус `finished`/следующий раунд.

- [ ] **Step 1: Падающие тесты:** (а) 30 вызовов `closeDay` доводят игру до `finished`, на каждом шаге `verifyRoundBalance.ok`; (б) **Review 5:** два параллельных `closeDay(gameId, 1)` → один успешен, второй `StaleDay`, `day_closings` одна запись, платежи не продублированы (суммы по `cash_flows.status='paid'` равны единичному прогону); (в) `advanceToDay(…, 10)` закрывает дни 1…10 по порядку; повтор `advanceToDay(…, 10)` ничего не делает; (г) искусственно испорченная проводка (прямой SQL, обход движка) → `closeRound` бросает `RoundBalanceError` и игра не завершается; (д) операция во время паузы → `rejected` `game_not_running`; (е) `closeRound` возвращает рейтинг по чистой прибыли, взносы акционеров не входят в прибыль, банк с отозванной лицензией помечен.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): game control, day closing and round balance check`.

### Task 23: Межбанк, события и новости в базе

**Files:**
- Modify: `banker/src/server/service.ts`
- Test: `banker/tests/db/market-events.test.ts`

**Interfaces:**
- Produces:
```ts
export async function placeOrder(sql: Sql, a: { bankId: string; idempotencyKey: string; side: 'offer' | 'request'; amount: Decimal; rate: Decimal; termDays: number }): Promise<{ orderId: string } | { blockers: Blocker[] }>;
export async function cancelOrder(sql: Sql, a: { bankId: string; orderId: string }): Promise<void>;
export async function takeOrder(sql: Sql, a: { bankId: string; orderId: string; amount: Decimal; idempotencyKey: string }): Promise<{ status: 'applied' | 'replayed' } | { blockers: Blocker[] }>;
export async function listOrders(sql: Sql, gameId: string): Promise<(MarketOrder & { bankName: string; reliability: 'green' | 'yellow' | 'red' })[]>;
export async function triggerEvent(sql: Sql, gameId: string, ev: GameEvent): Promise<{ newsCount: number }>;
export async function listNews(sql: Sql, bankId: string, sinceId?: number): Promise<NewsItem[]>;
```
`takeOrder` блокирует обе строки банков в порядке id и строку заявки.

- [ ] **Step 1: Падающие тесты:** (а) предложение → принятие другим банком: балансы обоих изменились, календари у обоих зеркальны; (б) **две одновременные попытки принять одну заявку целиком** → успешна одна, у второго блокер, деньги не задвоены; (в) взаимные принятия в противоположном порядке банков (A берёт у B, B берёт у A) параллельно — без deadlock (оба завершаются); (г) повтор `takeOrder` с тем же ключом → `replayed`; (д) `triggerEvent` `mass_withdrawal` пишет проводки у выбранных банков и новости; `fx_change` меняет `games.fx_rate`; (е) `listNews` отдаёт только новости банка и общие; (ж) закрытие дня снимает заявки отозванного банка.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): interbank orders, events and news persistence`.

### Task 24: Завершение этапа

**Files:**
- Create: `banker/README.md` (раздел «Разработка»: как запустить тесты и локальную БД; раздел «Правила и допущения» — заготовка с упрощениями движка, полное оформление — этап 4)
- Modify: корневой `.gitignore` не менять; `banker/.gitignore` — `node_modules`, `.env*`, `.next`.

- [ ] **Step 1:** `cd banker && npx tsc --noEmit && npx vitest run` → всё зелёное; `scripts/test-db.sh start && TEST_DATABASE_URL=$(scripts/test-db.sh url) npx vitest run tests/db` → зелёное; `scripts/test-db.sh stop`.
- [ ] **Step 2:** Выписать в `banker/README.md` фактически принятые упрощения (формулы нормативов, валютная индексация, оценка стоимости вариантов), сверить с дизайном §7, §9, §10; расхождения с дизайном — отдельным списком.
- [ ] **Step 3: Commit** `docs(banker): phase 1 readme and assumptions`; **Push** `git push origin claude/banker-simulator-website-c0zfir`.
- [ ] **Step 4:** Следующий шаг — план этапа 2 (экраны игрока и API) поверх фактических сигнатур `src/server/service.ts`.
