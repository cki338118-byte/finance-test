# «БАНКИР» — Этап 2: вход команд, API и экраны игрока

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Игрок-команда входит на сайт, видит свой банк и проводит операции через понятные экраны на русском: главная, «Привлечь деньги», «Выдать кредит», межбанковский рынок, «Календарь денег», «Риски», «Сколько я зарабатываю», «Финансы», история, рейтинг, справка. Всё считает движок этапа 1.

**Architecture:** Next.js 16 (App Router) в папке `banker/`. Серверная часть — обычные Route Handlers на Web `Request`/`Response` (их можно вызывать в тестах напрямую), которые проверяют подписанную cookie-сессию и вызывают `src/server/service.ts`. Экраны — клиентские компоненты, которые опрашивают JSON-API раз в несколько секунд. Клиент не импортирует движок (он использует `node:crypto`), только `src/lib/*` и типы ответов.

**Tech Stack:** Next.js 16.5 + React 19 + TypeScript, `jose` (подпись сессии), `scrypt` из Node (пароли), Vitest, Playwright (уже установлен в среде; подключается через `createRequire`, ставить не нужно), собственный CSS с переменными (светлая/тёмная тема).

**Spec:** `docs/superpowers/specs/2026-12-06-banker-simulator-design.md` (§15 — интерфейс игрока, §16 — безопасность) и этап 1: `docs/superpowers/plans/2026-12-06-banker-phase1-engine.md`. Панель администратора, события из интерфейса, демо-игра и инструкция развёртывания — этапы 3–4.

## Global Constraints

- Весь текст для игрока — по-русски, простыми словами: «Привлечь деньги», «Выдать кредит», «Межбанковский рынок», «Финансы и риски», «Выданные кредиты», «Деньги, доступные для выплат». Формулы — только на странице «Как это считается».
- У каждого показателя и норматива кнопка «Что это значит?» с коротким текстом из словаря `src/lib/glossary.ts` (≤ 280 символов, без формул).
- Состояние «хорошо/риск/проблема» — цвет **и** значок **и** слово (✓ / ⚠ / ✕), не только цвет.
- Суммы на экранах — «млрд сумов» (`formatSum`), вводятся в млрд (запятая или точка, до 3 знаков); в API деньги — строки в сумах, ставки — строки-доли («0.22»).
- Клиентский код не импортирует `src/engine/*` (кроме `src/lib/format.ts` и типов); серверный — только из `src/server/*` и `src/engine/*`.
- Next.js 16: `cookies()`/`params` асинхронные; обработчики маршрутов — функции над Web `Request`; чтение/запись cookie в API — через заголовки `Cookie`/`Set-Cookie` (тестируется без Next).
- Игрок видит и меняет только свой банк (банк берётся из сессии, а не из запроса). Ошибки API — JSON `{ error: { code, message } }` с русским `message`; ни одной необработанной 500 на плохой ввод.
- Темы: светлая и тёмная, переключатель в шапке, запоминается в `localStorage`; страницы читаются на ширине 375 px без горизонтальной прокрутки.
- Секреты не коммитятся: `DATABASE_URL`, `SESSION_SECRET`, `ADMIN_PASSWORD` — только переменные окружения (`.env.example` уже есть).
- Деньги в движке и API — `Decimal`/строки; `number` для денег в клиенте запрещён (ввод разбирается в строку и проверяется на сервере тем же `parseAmount`).

## Review Focus

1. **Враждебный ввод в API и вход** (мусорный JSON, не-строки, огромные тела, подделанная/просроченная cookie, неверный пароль) → 400/401 с русским сообщением, не 500 и не утечка деталей — Tasks 2–4, 7.
2. **Доступ к чужому банку** (подмена `bankId` в теле/адресе, снятие чужой заявки, чтение чужих данных) → игнорируется/403, видны только данные банка из сессии — Tasks 4, 5, 7.
3. **Двойное нажатие «Подтвердить» и повтор после обрыва связи** → одна операция (общий ключ), кнопка блокируется на время запроса — Tasks 7, 11, 12.
4. **Устаревший экран** (день закрыт или ставки изменены, пока студент смотрел предпросмотр) → «Условия изменились, посмотрите ещё раз», предпросмотр обновляется, деньги не списаны — Tasks 7, 11.
5. **Пустые и крайние состояния и узкий экран** (нет кредитов, нет разрывов, нет облигаций, огромные и малые суммы, ширина 375 px, тёмная тема) → без падений и горизонтальной прокрутки — Tasks 9, 16, 17.

---

## Структура файлов

```
banker/
  next.config.ts  tsconfig.json (обновить)  vitest.config.ts (обновить)  e2e/ (скриншоты и вспомогательное)
  src/app/
    layout.tsx  globals.css  page.tsx (вход)
    api/login|logout|me/route.ts
    api/bank/{overview,instruments,loan-options,preview,commit,calendar,risks,earnings,finance,history,news}/route.ts
    api/market/{route,place,take,cancel}/route.ts   api/rating/route.ts
    bank/layout.tsx  bank/page.tsx  bank/{raise,lend,market,calendar,risks,earnings,finance,history,rating}/page.tsx  rules/page.tsx
  src/components/  Shell.tsx TopBar.tsx KpiCard.tsx HelpButton.tsx StatusBadge.tsx PreviewCard.tsx AmountField.tsx TermField.tsx
                   Warnings.tsx Chart.tsx (SVG) Toast.tsx Tabs.tsx
  src/lib/         glossary.ts  api-types.ts  units.ts  client/api.ts  client/useApi.ts  client/theme.ts
  src/server/      auth.ts  inputs.ts  http.ts  runtime.ts  views.ts
  tests/           auth.test.ts inputs.test.ts views.test.ts glossary.test.ts units.test.ts
  tests/api/       *.test.ts (обработчики маршрутов на реальной базе)
  tests/ui/        harness.ts + *.test.ts (Playwright против `next start`)
  scripts/dev-seed.ts
```

## Общие контракты

```ts
// src/lib/api-types.ts — JSON, как его видит клиент (деньги — строки в сумах)
export type Money = string;
export interface ApiError { error: { code: string; message: string } }
export interface MeResponse { bank: { id: string; name: string; status: 'active' | 'revoked' };
  game: { id: string; name: string; status: 'draft' | 'running' | 'paused' | 'finished'; day: number; totalDays: number;
          daysLeft: number; lessonEnd: string | null; daysInMonth: number } }
// Остальные типы ответов объявляются в Task 5–6 вместе с их построителями и тестами.

// src/lib/units.ts
export function billionsToSum(input: string): string | null;   // «2,5» → "2500000000"; null при мусоре/больше 3 знаков/≤ 0
export function percentToRate(input: string): string | null;   // «22,5» → "0.225"; null при мусоре/вне 0…100
export const TERM_MIN = 1;

// src/server/auth.ts
export function hashPassword(plain: string): string;                         // "scrypt$<salt>$<hash>" (hex)
export function verifyPassword(plain: string, stored: string): boolean;     // постоянное время
export interface Session { bankId: string; gameId: string }
export function signSession(s: Session, secret: string, ttlSeconds?: number): Promise<string>;   // jose HS256, по умолчанию 12 ч
export function verifySession(token: string, secret: string): Promise<Session | null>;
export function sessionCookie(token: string | null): string;                 // значение заголовка Set-Cookie (httpOnly, sameSite=lax, path=/, secure вне разработки); null — удалить
export function readSessionToken(cookieHeader: string | null): string | null;
export function findBankForLogin(sql: Sql, team: string, password: string): Promise<{ bankId: string; gameId: string; name: string } | null>;

// src/server/inputs.ts
export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };
export function parseOperationInput(json: unknown): Parsed<OperationInput>;          // строгая проверка полей и типов
export function parseOrderInput(json: unknown): Parsed<{ side: 'offer' | 'request'; amount: Decimal; rate: Decimal; termDays: number }>;
export function parseTakeInput(json: unknown): Parsed<{ orderId: string; amount: Decimal; idempotencyKey: string }>;

// src/server/http.ts
export const json = (data: unknown, status?: number) => Response;           // Decimal → строка
export const fail = (status: number, code: string, message: string) => Response;
export function withBank(handler: (a: { req: Request; bankId: string; gameId: string; sql: Sql }) => Promise<Response>): (req: Request) => Promise<Response>;
// withBank: 401 без/с неверной сессией; перехватывает GameStateError (409), StaleDay (409), прочие → 500 «Что-то пошло не так» без деталей
```

---

### Task 1: Каркас Next.js, тема и стенд для проверки в браузере

**Files:**
- Modify: `banker/package.json`, `banker/tsconfig.json`, `banker/vitest.config.ts`, `banker/.gitignore`
- Create: `banker/next.config.ts`, `banker/src/app/layout.tsx`, `banker/src/app/globals.css`, `banker/src/app/page.tsx` (заглушка), `banker/src/lib/client/theme.ts`
- Create: `banker/tests/ui/harness.ts`; Test: `banker/tests/ui/smoke.test.ts`

**Interfaces:** Produces: `harness.ts` — `startApp(opts?: { env?: Record<string,string> }): Promise<{ url: string; sql: Sql; stop(): Promise<void>; browser: Browser; newPage(opts?: { width?: number; height?: number; dark?: boolean }): Promise<Page> }>` (создаёт отдельную БД через `freshDb`, запускает `next start` на свободном порту с `DATABASE_URL`/`SESSION_SECRET`, открывает Chromium через `createRequire('playwright')`); `theme.ts` — `initThemeScript: string`, `setTheme(t: 'light' | 'dark')`.

- [ ] **Step 1: Падающий тест** `tests/ui/smoke.test.ts` (пропускается без `TEST_DATABASE_URL`): сервер отвечает 200 на `/`; `<html lang="ru">`; заголовок страницы содержит «Банкир»; переключатель темы (`data-testid="theme-toggle"`) меняет `html[data-theme]` с `light` на `dark` и значение сохраняется после перезагрузки; тёмный `prefers-color-scheme` без сохранённого значения даёт `dark`.
- [ ] **Step 2: Run** `npm run build && TEST_DATABASE_URL=$(scripts/test-db.sh url) npx vitest run tests/ui/smoke.test.ts` → FAIL.
- [ ] **Step 3: Реализовать:** зависимости `next@16`, `react@19`, `react-dom@19`, `jose`, `@types/react`, `@types/react-dom`; `package.json`: скрипты `dev`, `build`, `start`, `test:ui`, поле `engines.node >=20.9`; `tsconfig.json` под Next (`jsx: preserve`, плагин `next`, `include` с `.next/types`), без поломки Vitest; `next.config.ts` (`reactStrictMode`, `poweredByHeader: false`); `globals.css` — токены цветов/радиусов/теней для двух тем, крупные кнопки, карточки, `@media (max-width: 480px)`; `layout.tsx` — `lang="ru"`, инлайн-скрипт темы до отрисовки. Harness: сборка не выполняется (предусловие `npm run build`), ошибка с подсказкой, если `.next` нет.
- [ ] **Step 4: Run** тот же тест → PASS; `npm test` (движок) по-прежнему зелёный. **Commit** `feat(banker): next.js shell, theming and browser test harness`.

### Task 2: Пароли и сессии

**Files:** Create: `banker/src/server/auth.ts`; Test: `banker/tests/auth.test.ts`, `banker/tests/api/auth-db.test.ts`

**Interfaces:** Produces: `auth.ts` из «Общих контрактов».

- [ ] **Step 1: Падающие тесты:** пароль хэшируется (в хэше нет пароля, два хэша одного пароля различаются), `verifyPassword` верен для правильного и ложен для неправильного, пустого и «битого» хэша (без исключения); подпись сессии: круг `signSession → verifySession` возвращает `{bankId, gameId}`; изменённый символ токена, другой секрет, просроченный токен (`ttlSeconds: -1`), мусорная строка → `null`; `sessionCookie(token)` содержит `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age`, а `sessionCookie(null)` — `Max-Age=0`; `readSessionToken("a=1; banker_session=XYZ; b=2")` → `"XYZ"`; БД: `findBankForLogin` находит банк по названию команды (без учёта регистра и пробелов по краям) и паролю, не находит при неверном пароле/названии, не берёт банки завершённых игр, при двух играх с одним названием выбирает более свежую незавершённую.
- [ ] **Step 2–4:** Run → FAIL → реализовать (`crypto.scryptSync`, `timingSafeEqual`, `jose`) → PASS. **Commit** `feat(banker): passwords, signed sessions and team lookup`.

### Task 3: Разбор входных данных и единицы

**Files:** Create: `banker/src/server/inputs.ts`, `banker/src/lib/units.ts`; Test: `banker/tests/inputs.test.ts`, `banker/tests/units.test.ts`

**Interfaces:** Produces: `inputs.ts`, `units.ts` из «Общих контрактов».

- [ ] **Step 1: Падающие тесты** `units`: `billionsToSum('2,5') === '2500000000'`, `'200' → '200000000000'`, `' 0,001 '→'1000000'`, отказ (`null`) для `''`, `'abc'`, `'-1'`, `'0'`, `'1,2345'`, `'1e3'`; `percentToRate('22,5') === '0.225'`, `'18' → '0.18'`, отказ для `'0'`, `'100'`, `'101'`, `'x'`. `inputs`: по одному корректному примеру на каждый из восьми видов операции даёт `ok:true` с `Decimal`-суммами; отказ с русским сообщением для: не объект/`null`/массив, неизвестный `type`, `amount` числом (не строкой), отрицательная/нулевая/слишком большая (> 1e18) сумма, `termDays` дробный/строка/отрицательный, лишние поля (`__proto__`, `bankId`), `rate` вне (0,1), неизвестный `instrument`. `parseOrderInput`/`parseTakeInput` — то же и обязательный `idempotencyKey` (строка 8–100 символов).
- [ ] **Step 2–4:** Run → FAIL → реализовать (никакого `Number(...)` для денег; только `parseAmount` и `Decimal`) → PASS. **Commit** `feat(banker): strict API input parsing and unit helpers`.

### Task 4: HTTP-слой и вход: `/api/login`, `/api/logout`, `/api/me`

**Files:** Create: `banker/src/server/runtime.ts`, `http.ts`, `banker/src/app/api/{login,logout,me}/route.ts`, `banker/src/lib/api-types.ts`; Test: `banker/tests/api/login.test.ts`

**Interfaces:** Consumes: Task 2–3. Produces: `runtime.ts` — `getSql(): Sql` (singleton в `globalThis`, `createSql(DATABASE_URL, { max: 1 })`), `getSecret(): string` (бросает понятную ошибку, если `SESSION_SECRET` короче 24 символов); `http.ts` из «Общих контрактов»; маршруты экспортируют `POST`/`GET` как функции над `Request`.

- [ ] **Step 1: Падающие тесты** (вызывают обработчики напрямую, реальная БД, игра на 2 банка): успешный вход (`POST /api/login {team, password}`) → 200, `Set-Cookie` с сессией, тело без хэша пароля; неверный пароль и несуществующая команда дают **одинаковый** ответ 401 «Неверное название команды или пароль»; тело не JSON / не объект / поля не строки / тело больше 10 КБ → 400; `GET /api/me` с cookie → `MeResponse` (день, осталось дней = `totalDays − day + 1`, статус игры, название банка); без cookie, с чужой подписью, с просроченной → 401; `POST /api/logout` → cookie удалена; `withBank`: исключение `GameStateError` → 409 с русским сообщением, неожиданное исключение → 500 с текстом «Что-то пошло не так. Попробуйте ещё раз.» и **без** текста исключения; ответ `json()` превращает `Decimal` в строки.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): login, logout and session-guarded API wrapper`.

### Task 5: Данные для экранов (часть 1): обзор, привлечение, кредиты, межбанк

**Files:** Create: `banker/src/server/views.ts` (часть 1), `banker/src/app/api/bank/{overview,instruments,loan-options}/route.ts`, `banker/src/app/api/market/route.ts`; Modify: `banker/src/lib/api-types.ts`; Test: `banker/tests/views.test.ts`, `banker/tests/api/views1.test.ts`

**Interfaces:**
```ts
// views.ts: чистые построители над движком (без БД) + DB-обёртки в service
export function buildOverview(bank: BankState, ctx: GameContext): OverviewResponse;        // dashboard(): kpis (+ подписи), alerts, threeAnswers, upcoming (первые 6), решения по разрывам (solveAllGaps → только заголовок и самый дешёвый), офферы банка (open), новости (последние 5)
export function buildInstruments(bank: BankState, ctx: GameContext): InstrumentsResponse;  // по каждому виду привлечения: название простыми словами, минимальный/максимальный срок, ставка по сроку-ориентиру, остаток дневного лимита, пояснение; отдельно текущие счета, облигации банка, РЕПО (свободный залог), капитал акционеров (остаток лимита)
export function buildLoanOptions(bank: BankState, ctx: GameContext): LoanOptionsResponse;  // виды кредитов (название, макс. срок, комиссия, допустимое обеспечение), заёмщики (имя, сектор, рейтинг A–D буквой и словом, макс. ставка, остаток спроса, доступные виды и обеспечение), средняя стоимость денег банка, свободные облигации и доходность гособлигаций по срокам
export function buildMarket(orders: (MarketOrder & { bankName: string; reliability: string })[], bank: BankState, ctx: GameContext): MarketResponse; // доска: заявки других банков с пояснением «вы получите/дадите … вернуть …», свои заявки отдельно, лучшие ставки по срокам
```
Каждый ответ содержит только данные банка из сессии и общие данные игры (названия других банков и их заявки на доске).

- [ ] **Step 1: Падающие тесты:** `buildOverview` для стартового банка: 9 показателей с подписью и ключом справки, светофор «зелёный» у здорового банка, у банка с разрывом — красный «Предстоящие выплаты» и предупреждение с датой; `buildInstruments`: лимит дня сразу после старта равен полному (регрессия ошибки первого дня), ставка по сроку 21 день совпадает с `fundingQuote`; `buildLoanOptions`: все 20 заёмщиков, у каждого `maxRate`, остаток спроса, вид кредита ↔ допустимое обеспечение согласованы; `buildMarket`: чужие заявки с пояснением простыми словами и **без** чужих данных, кроме названия и индикатора надёжности; API-тесты: 401 без сессии; ответ банка A не содержит ни одного идентификатора и названия банка B, кроме как на доске рынка; `?bankId=` в строке запроса игнорируется.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): overview, instruments, loan options and market views`.

### Task 6: Данные для экранов (часть 2): календарь, риски, прибыль, финансы, история, рейтинг

**Files:** Modify: `banker/src/server/views.ts`, `banker/src/lib/api-types.ts`; Create: `banker/src/app/api/bank/{calendar,risks,earnings,finance,history,news}/route.ts`, `banker/src/app/api/rating/route.ts`; Test: `banker/tests/views2.test.ts`, `banker/tests/api/views2.test.ts`

**Interfaces:**
```ts
export function buildCalendar(bank: BankState, ctx: GameContext, mode: 'day' | 'week' | 'month' | 'game', anchor: number): CalendarResponse;
 // дни: номер, подпись «21-го числа», строки «+/− сумма — смысл», остаток на конец дня, признак «ниже резерва»; разрывы с сообщением gapMessage и вариантами (solveAllGaps: заголовок, стоимость, ставка, срок, «ориентировочно», доступен/причина, самый дешёвый, итоговая прибыль, готовые параметры операции в формате входа API, день проведения); ряд остатков для графика на весь остаток игры
export function buildRisks(bank, ctx): RisksResponse;        // assessRisks → уровень словом и цветом, ущерб, причина, способы
export function buildEarnings(bank, ctx): EarningsResponse;  // earningsReport: строки доходов/расходов в трёх колонках, итоги, ROA/ROE/NIM (или «пока мало данных»), светофор, подпись «за сегодня банк заработал…»
export function buildFinance(bank, ctx): FinanceResponse;    // обязательства (сделки-пассивы: что, сколько, ставка, срок, когда платить), выданные кредиты (заёмщик, рейтинг, остаток, ставка, срок), ближайшие платежи, нормативы (значение и лимит простыми словами, светофор, штраф за день), нарушения и штрафы (история), деньги для выплат
export function buildHistory(bank, ctx, limit): HistoryResponse;   // операции и проводки-события игрока в человеческом виде (не «дебет/кредит»): «День 3 · Привлечено 200 млрд на 30 дней»
export function buildRating(banks: RatingRow[], me: string): RatingResponse; // место, название, чистая прибыль; банки без лицензии — внизу «вне зачёта»; ничего больше
```

- [ ] **Step 1: Падающие тесты:** календарь стартового банка в режиме `month` — 30 дней, суммы строк дня сходятся с остатком; на сценарии из ТЗ (депозит 100 млрд/21 дн. + кредит 100 млрд/26 дн.) в ответе ровно один разрыв, сообщение «ОПАСНОСТЬ! 21-го числа вашему банку не хватит 80 млрд сумов для возврата депозита.», пять вариантов, у самого дешёвого `cheapest: true` (продление), у «придержать деньги» нет параметров операции; `week` без разрывов не падает; риски — пять элементов с уровнем словами «низкий/средний/высокий»; прибыль — три колонки у каждой строки, пустой банк даёт «пока мало данных» вместо чисел; финансы: нормативы все шесть, у нарушенного есть штраф за день; история: операции в порядке убывания, без технических слов («ACCRUED», «дебет»); рейтинг: свой банк помечен, другие показаны только именем и прибылью; API: 401 без сессии, `mode` вне списка → 400, `anchor` не число → 400.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): calendar, risks, earnings, finance, history and rating views`.

### Task 7: Операции через API: предпросмотр, подтверждение, межбанк

**Files:** Create: `banker/src/app/api/bank/{preview,commit}/route.ts`, `banker/src/app/api/market/{place,take,cancel}/route.ts`; Test: `banker/tests/api/operations.test.ts`

**Interfaces:** `POST /api/bank/preview {input}` → `OperationPreview` (JSON) или 400/422; `POST /api/bank/commit {input, idempotencyKey, expectedHash?}` → 200 `{status:'applied'|'replayed', preview}` | 409 `{error:{code:'terms_changed'|…}}` | 422 `{error:{code, message}, blockers}`; `POST /api/market/place {side, amount, rate, termDays, idempotencyKey}`; `POST /api/market/take {orderId, amount, idempotencyKey}`; `POST /api/market/cancel {orderId}`.

- [ ] **Step 1: Падающие тесты** (обработчики + реальная БД, 2 банка, игра идёт): предпросмотр не пишет в БД; подтверждение с хэшем проводит и возвращает `applied`; **Review 3:** четыре одновременных подтверждения с одним ключом → одна сделка (`applied` + `replayed`); **Review 4:** смена ставки рынка после предпросмотра → 409 `terms_changed` с русским текстом, в БД ничего нового; отказ движка (нет денег/лимит) → 422 с `blockers[0].message` по-русски; **Review 1:** мусорные тела (не JSON, массив, неверные типы, лишние поля) → 400, без 500; **Review 2:** в теле `bankId` игнорируется и операция идёт по банку сессии; снять чужую заявку → 403/404 и заявка остаётся; принять свою заявку → 422 `own_order`; игра на паузе → 409/422 «Игра на паузе»; вход без cookie → 401. Сквозной тест: предложение → принятие другим банком: деньги и календари обоих изменились, `verifyRoundBalance` — ok.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): operation and interbank API with idempotency`.

### Task 8: Клиентская основа: запросы, справка, общие компоненты

**Files:** Create: `banker/src/lib/glossary.ts`, `banker/src/lib/client/{api.ts,useApi.ts}`, `banker/src/components/{HelpButton,StatusBadge,KpiCard,Warnings,AmountField,TermField,PreviewCard,Tabs,Toast,Chart}.tsx`; Test: `banker/tests/glossary.test.ts`, `banker/tests/ui/components.test.ts`

**Interfaces:**
```ts
// glossary.ts
export const GLOSSARY: Record<string, { title: string; text: string }>;   // ключи: 9 показателей, 6 нормативов, 5 рисков, а также rating, collateral, expected_loss, interest_day, repo, interbank, bonds, reserve_required, accrued, extension
// client/api.ts
export function api<T>(path: string, init?: { method?: 'GET' | 'POST'; body?: unknown }): Promise<T>;   // бросает ApiFailure { status, code, message, blockers? }; 401 → переход на «/»
export function newKey(): string;                                  // crypto.randomUUID()
// client/useApi.ts
export function useApi<T>(path: string | null, opts?: { pollMs?: number }): { data: T | null; error: ApiFailure | null; loading: boolean; reload(): void };
// components
<PreviewCard preview onConfirm busy /> — заголовок-предложение (headline), «что изменится» до/после, предупреждения (⚠/✕), график платежей, «Подтвердить» и «Отмена»
<AmountField label valueBn onChange /> — ввод в млрд, подсказка «= 200 млрд сумов»; <TermField min max value onChange /> — ползунок + поле
```

- [ ] **Step 1: Падающие тесты:** `glossary.test`: есть все ключи (девять показателей, шесть нормативов, пять рисков и перечисленные), каждый текст ≤ 280 символов, не содержит знаков формул (`=`, `×`, `/` между словами) и русских терминов без пояснения из списка «CAR», «LCR», «NSFR» (они допустимы только в `title` в скобках); `components.test` (Playwright на тестовой странице `/dev/components`, доступной только вне production): `HelpButton` открывает и закрывает пояснение по клику и клавише Esc, `AmountField` показывает «= 2,5 млрд сумов» для «2,5» и подсвечивает ошибку для «abc», `StatusBadge` рендерит значок и слово для трёх состояний, `PreviewCard` блокирует кнопку при `busy`.
- [ ] **Step 2–4:** Run → FAIL → реализовать (стили в `globals.css`) → PASS. **Commit** `feat(banker): client foundation, glossary and shared components`.

### Task 9: Вход и каркас страниц игрока

**Files:** Modify: `banker/src/app/page.tsx`; Create: `banker/src/app/bank/layout.tsx`, `banker/src/components/{Shell,TopBar}.tsx`; Test: `banker/tests/ui/login-shell.test.ts`

- [ ] **Step 1: Падающий UI-тест** (`startApp`, игра на 2 банка, `status = running`): неверный пароль — понятная ошибка на странице, без перехода; верный — переход на `/bank`; шапка показывает название команды, «День 1 из 30 · осталось 30 дней», переключатель темы и колокольчик новостей; при заданном `lesson_end` — «Занятие: N мин»; навигация: «Главная», «Календарь денег», «Риски», «Сколько я зарабатываю», «Финансы», «Рейтинг», «Справка» работает по клику; кнопка «Выйти» возвращает на вход, после чего `/bank` снова ведёт на вход; прямой заход на `/bank` без сессии перенаправляет на `/`; **Review 5:** на ширине 375 px нет горизонтальной прокрутки (`scrollWidth ≤ clientWidth`), навигация превращается в нижнюю панель или меню.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): login page and player shell`.

### Task 10: Главная страница банка

**Files:** Create: `banker/src/app/bank/page.tsx`; Test: `banker/tests/ui/home.test.ts`

- [ ] **Step 1: Падающий UI-тест:** три блока «Сколько у меня денег?», «Сколько я заработал?», «Какие проблемы могут возникнуть?» с текстами из `threeAnswers`; девять карточек показателей, у каждой значок состояния, слово и кнопка «Что это значит?» (открывает текст из словаря); четыре большие кнопки «Привлечь деньги», «Выдать кредит», «Межбанковский рынок», «Финансы и риски» ведут на свои экраны; при разрыве — красное предупреждение «ОПАСНОСТЬ! …» со ссылкой «Что делать» на календарь; здоровый банк — «Всё хорошо»; данные обновляются сами (после закрытия дня через сервис значения меняются без перезагрузки за ≤ 6 с); состояние загрузки и ошибки сети показаны словами.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): bank home page`.

### Task 11: «Привлечь деньги»

**Files:** Create: `banker/src/app/bank/raise/page.tsx`; Test: `banker/tests/ui/raise.test.ts`

- [ ] **Step 1: Падающий UI-тест:** на странице карточки: депозиты населения, депозиты предприятий, текущие счета, межбанковский кредит (ссылка на рынок), выпуск облигаций, РЕПО, капитал акционеров — у каждой ставка простыми словами («Банк заплатит 14% годовых») и остаток лимита; выбор «Депозиты предприятий» → ввод «200» и срок 30 → живой предпросмотр показывает **дословно** «Вы привлечёте 200 млрд сумов на 30 дней под …% годовых. Проценты составят … Возврат основной суммы — 30-го числа.», график платежей, изменение резервов и денег; «Подтвердить» проводит операцию (на экране «Готово!» и ссылка в календарь), деньги на главной выросли на 200 млрд; **Review 3:** двойной быстрый клик по «Подтвердить» даёт одну операцию (в БД одна сделка), кнопка блокируется; **Review 4:** если администратор сменил ставку рынка между предпросмотром и подтверждением — сообщение «Условия изменились, посмотрите ещё раз», предпросмотр перезагружен, деньги не списаны; ошибка «сумма выше дневного лимита» — по-русски у поля ввода; предложение крупного вкладчика (событие) показано отдельной карточкой с кнопкой «Принять».
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): raise money page`.

### Task 12: «Выдать кредит» и облигации

**Files:** Create: `banker/src/app/bank/lend/page.tsx`; Test: `banker/tests/ui/lend.test.ts`

- [ ] **Step 1: Падающий UI-тест:** вкладки «Кредиты» и «Облигации»; кредит: выбор вида, заёмщика (с рейтингом словом «надёжный/средний/рискованный/очень рискованный», рыночной ставкой и остатком спроса), суммы, ставки (ползунок до рыночной, подсказка «заёмщик не согласится платить больше N%»), срока, обеспечения и способа платежей → предпросмотр с фразой «Этот кредит принесёт банку примерно … процентного дохода. С учётом риска ожидаемая прибыль составляет …», оценка «Выгодно / Есть риск / Невыгодно» с причинами, график платежей, влияние на нормативы и штрафы; кредит D-заёмщику без залога по предельной ставке показывает «Невыгодно» и объяснение; ставка выше предельной — отказ у поля; подтверждение проводит кредит и деньги уменьшаются; облигации: покупка (срок, номинал, цена, доход) и продажа (лоты, остаток свободных), пустое состояние «Облигаций нет» без ошибки.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): lend money and bonds page`.

### Task 13: Межбанковский рынок

**Files:** Create: `banker/src/app/bank/market/page.tsx`; Test: `banker/tests/ui/market.test.ts`

- [ ] **Step 1: Падающий UI-тест** (две сессии в разных контекстах браузера): банк A размещает предложение «Дам в долг 10 млрд на 5 дней под 16%», на доске банка B оно появляется за ≤ 6 с с названием банка, индикатором надёжности и пояснением «Вы получите 10 млрд, вернёте … 5-го числа»; B принимает целиком, деньги обоих банков меняются зеркально, календари обоих показывают платёж; частичное принятие (4 млрд); свою заявку принять нельзя (кнопки нет), снять можно; запрос «Нужны деньги» работает зеркально; ошибки («у банка не хватает денег», «меньше минимального лота») показаны по-русски; **Review 3:** двойной клик «Принять» → одна сделка.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): interbank market page`.

### Task 14: «Календарь денег» и решение разрыва

**Files:** Create: `banker/src/app/bank/calendar/page.tsx`; Test: `banker/tests/ui/calendar.test.ts`

- [ ] **Step 1: Падающий UI-тест:** переключатели «День / Неделя / Месяц / До конца игры»; для каждого дня строки «+200 млрд — привлечён депозит», «−100 млрд — возврат депозита» и остаток на конец дня; график остатка (SVG) с красной зоной ниже нуля; на сценарии из ТЗ — красный блок «ОПАСНОСТЬ! 21-го числа вашему банку не хватит 80 млрд сумов для возврата депозита.» и пять вариантов решения со стоимостью, ставкой, пометкой «ориентировочно» для межбанка без живых заявок и значком «Самый дешёвый»; «Выбрать» на варианте «продление депозита» открывает предпросмотр с заполненными параметрами и **не проводит** без подтверждения; в день разрыва вариант проводится и разрыв исчезает из календаря; вариант «придержать деньги» — только совет без кнопки операции; для банка без разрывов — «Разрывов не предвидится»; пустой день без платежей показан нейтрально.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): money calendar page with gap solutions`.

### Task 15: «Риски» и «Сколько я зарабатываю»

**Files:** Create: `banker/src/app/bank/risks/page.tsx`, `banker/src/app/bank/earnings/page.tsx`; Test: `banker/tests/ui/risks-earnings.test.ts`

- [ ] **Step 1: Падающий UI-тест:** риски: пять карточек с уровнем (значок + слово), возможным ущербом в млрд, причиной простыми словами и кнопками-способами решения, ведущими на нужный экран; прибыль: блок «Доходы» и «Расходы» с тремя колонками «Получено деньгами / Начислено, но ещё не получено / Ожидается в будущем» и пояснением разницы, итоги (валовая и чистая процентная прибыль, чистая прибыль), ROA/ROE/NIM с «Что это значит?» (в первый день — «пока мало данных»), светофор заработка и строка «За сегодня банк заработал…»; начисленный, но не выплаченный процент не попадает в колонку «Получено».
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): risks and earnings pages`.

### Task 16: «Финансы», история, рейтинг, справка

**Files:** Create: `banker/src/app/bank/{finance,history,rating}/page.tsx`, `banker/src/app/rules/page.tsx`; Test: `banker/tests/ui/finance-misc.test.ts`

- [ ] **Step 1: Падающий UI-тест:** «Финансы и риски» — вкладки «Обязательства», «Предстоящие платежи», «Нормативы», «Штрафы», «Кредитные риски», «Разрывы»; нормативы — шесть строк со светофором, понятным значением («Запас прочности капитала: 26%, нужно не меньше 12%») и штрафом за день при нарушении; после закрытия дня с нарушением во вкладке «Штрафы» появляется запись с причиной; история — операции и новости по убыванию, фильтр «Только мои операции»; рейтинг — место и прибыль, свой банк выделен, банк без лицензии внизу «вне зачёта»; «Как это считается» открывается без входа, содержит формулы нормативов и явный список упрощений; в сообщениях нет технических слов («ACCRUED», «дебет», «кредит» как проводка); **Review 5:** пустые состояния (нет кредитов/штрафов/новостей) без ошибок.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS. **Commit** `feat(banker): finance hub, history, rating and rules pages`.

### Task 17: Адаптивность, тёмная тема, доступность и проверка языка

**Files:** Modify: `banker/src/app/globals.css` и компоненты по результатам; Create: `banker/tests/ui/polish.test.ts`

- [ ] **Step 1: Падающий UI-тест** по всем экранам игрока в двух темах и на ширинах 375 и 1280 px: нет горизонтальной прокрутки; у каждой кнопки и поля есть доступное имя (`aria-label`/текст), все интерактивные элементы достижимы Tab и имеют видимый фокус; контраст основного текста ≥ 4,5:1 в обеих темах (расчёт по вычисленным цветам); на страницах нет запрещённых слов-сокращений без пояснения («CAR», «LCR», «NSFR», «NIM», «ROA», «ROE» допустимы только внутри текста «Что это значит?» или в скобках после русского названия); ни одного текста вида «undefined», «NaN», «[object Object]», «null».
- [ ] **Step 2–4:** Run → FAIL → исправить найденное (CSS и разметка) → PASS. **Commit** `feat(banker): responsive layout, dark theme, accessibility and copy checks`.

### Task 18: Стенд для ручной проверки, сквозной сценарий и скриншоты

**Files:** Create: `banker/scripts/dev-seed.ts`, `banker/e2e/screenshots.test.ts` (в `tests/ui/`), `docs/screenshots/*.png`; Modify: `banker/README.md`, `banker/package.json` (скрипт `dev:seed`)

**Interfaces:** `npm run dev:seed` — создаёт игру «Демо» на 4 банка (названия «Альфа», «Бета», «Гамма», «Дельта», пароли печатаются в консоль), запускает её и печатает адреса входа; читает `DATABASE_URL`.

- [ ] **Step 1: Падающий UI-тест сквозного сценария ТЗ:** студент «Альфа» входит; привлекает 100 млрд на 21 день; выдаёт кредит 100 млрд на 26 дней; в календаре видит предупреждение 21-го числа; выбирает самый дешёвый вариант, подтверждает его в день 21 (после `advanceToDay(21)` через сервис); к 30-му дню нет аварийного кредита, итоговая прибыль на экране «Сколько я зарабатываю» совпадает с `projectProfit` на день 1 за вычетом стоимости варианта (±0,05); тест сохраняет скриншоты экранов (светлая и тёмная темы, 1280 и 375 px) в `docs/screenshots/`.
- [ ] **Step 2–4:** Run → FAIL → реализовать `dev-seed` и обновить README (локальный запуск, переменные, Root Directory `banker` для Vercel) → PASS. **Commit** `feat(banker): dev seed script, end-to-end student journey and screenshots`. **Push.**

### Task 19: Завершение этапа 2

- [ ] **Step 1:** `npm run typecheck`, `npm test`, `npm run build`, `TEST_DATABASE_URL=$(scripts/test-db.sh url) npx vitest run` — всё зелёное; отдельно открыть в браузере каждый экран и просмотреть скриншоты на предмет визуальных дефектов (обрезанный текст, налезающие блоки, нечитаемые цвета) — найденное исправляется тестом-регрессией.
- [ ] **Step 2:** Обновить `banker/README.md` (статус «этап 2 готов», список экранов и API, отличия от дизайна), сохранить журнал решений в `docs/superpowers/plans/2026-12-07-banker-phase2-player-ui.rulings.md`; **Commit** `docs(banker): phase 2 readme and rulings`; **Push**.
