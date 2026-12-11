# «Банкир», этап 3: панель администратора — план реализации

> **Для исполнителя:** ОБЯЗАТЕЛЬНЫЙ суб-навык — superpowers:executing-plans (задачи выполняются по порядку, в этой сессии) или superpowers:subagent-driven-development. Шаги отмечаются `- [ ]`. Каждая задача: тесты → красный прогон → код → зелёный прогон → `scripts/check-all.sh` → коммит.

**Цель:** преподаватель сам ведёт занятие в браузере: создаёт игру и команды, управляет временем, меняет настройки, запускает события, смотрит все банки и журнал, проверяет баланс и закрывает раунд.

**Архитектура:** отдельный вход администратора (пароль из `ADMIN_PASSWORD`, своя подписанная cookie), все его запросы — `/api/admin/*` через обёртку `withAdmin`; страницы `/admin/*` на тех же компонентах и стилях, что у игрока. Бизнес-логика — в `src/server/admin*.ts` и чистых модулях движка (каталог настроек, случайные дефолты); «зайти в банк» — отдельная сессия «только чтение» в cookie игрока. Движок и схема базы получают немного нового: параметры игры, номер сессии банка, журнал попыток входа.

**Стек:** Next.js 16 (App Router), TypeScript, `decimal.js`, `postgres`, `jose`, Vitest, Playwright (предустановлен; harness `tests/ui/harness.ts`), PostgreSQL 16 (`scripts/test-db.sh`).

**Спецификация:** `docs/superpowers/specs/2026-12-06-banker-simulator-design.md` (§13 события, §14 панель администратора, §10 регулятор, §12 рейтинг, §20 этап 3). Состояние кода — `banker/README.md` (этапы 1–2 готовы); журнал решений прошлого этапа — `…phase2-player-ui.rulings.md`.

## Global Constraints

- Весь текст — по-русски, простыми словами; деньги в интерфейсе — «млрд сумов» (`formatSum`), вводятся в млрд (запятая или точка, до 3 знаков); проценты вводятся в процентах; в API деньги — строки в сумах, ставки — строки-доли («0.22»); `number` для денег запрещён.
- Вход администратора — пароль в переменной окружения `ADMIN_PASSWORD`; пароля по умолчанию нет: если переменная не задана или короче 8 знаков, вход администратора выключен (503 с понятным текстом). Секреты не коммитятся.
- Каждое изменение настроек сохраняется в `settings_log` с игровым днём и автором и действует **только на новые операции** (уже открытые сделки не меняются).
- Пароли команд показываются **один раз** (при создании или смене) и хранятся только как `scrypt`-хэш; смена пароля сразу выбрасывает старые входы этой команды.
- Администратор видит всё; игрок — только свой банк (банк берётся из сессии). Режим «зайти в банк» — только чтение: всё, что меняет данные, отвечает 403.
- Ошибки API — JSON `{ error: { code, message } }` с русским `message`; плохой ввод — 400/401/403/404/409/422/429, но не 500; внутренние детали наружу не отдаются.
- Клиентский код не импортирует `src/engine/*` (кроме `src/lib/format.ts` и типов); серверный — только из `src/server/*` и `src/engine/*`. Next.js 16: `params` и `cookies()` асинхронные; обработчики маршрутов — функции над Web `Request`.
- Состояние «хорошо / риск / проблема» — цвет **и** значок **и** слово (✓ / ⚠ / ✕). Страницы читаются на 375 px без горизонтальной прокрутки; светлая и тёмная темы; у каждой кнопки и поля есть имя; на экранах нет «undefined / NaN / null».
- Правила работы с тестами (из этапа 2): каждый новый тест сначала красный; браузерные тесты ждут конкретный ответ сервера или элемент (а не текст, который мог остаться от прошлого действия); для ключевых защит проводится мутационная проверка (сломать код → тест краснеет → вернуть); `scripts/check-all.sh` — обязательные ворота каждой задачи.

## Review Focus

1. **Чужой в админке:** запросы к `/api/admin/*` без cookie, с cookie игрока, с подделанной/просроченной cookie, при незаданном `ADMIN_PASSWORD` → 401/503, а cookie администратора и «режима просмотра» не дают прав записи в банк игрока — Tasks 5, 6.
2. **Подбор паролей и утечка паролей:** подряд неверные пароли (команды и администратора) → 429 с «подождите N мин», верный пароль после блокировки не помогает до конца окна; пароль команды виден один раз, после смены старый вход и старая cookie не работают — Tasks 5, 6, 7.
3. **Вредные настройки:** неизвестный параметр, не число, отрицательные и огромные значения, ставка ≥ 100%, минимальный срок больше максимального, подмена массива ставок → 400 с названием поля, конфиг игры не изменился ни на копейку (всё или ничего) — Tasks 2, 10.
4. **Двойное нажатие и два преподавателя:** два одновременных «Следующий день» / «Перейти к дню N» → день закрыт ровно один раз, второй получает 409 «день уже закрыт»; прерванное «Перейти к дню N» можно продолжить; событие нельзя применить в черновике и на завершённой игре — Tasks 8, 11, 14.
5. **Пустые и крайние состояния:** игра без команд, без событий, с пустым журналом, 25 команд в таблице, завершённая игра, узкий экран и тёмная тема на всех страницах `/admin/*` — Tasks 9, 13–18.

---

## Структура файлов

```
banker/
  db/schema.sql                      (+ games.options, banks.session_epoch, login_attempts)
  src/engine/gameOptions.ts          параметры игры
  src/engine/settings.ts             каталог настроек: проверка, применение, различие с настройками по умолчанию
  src/engine/randomDefaults.ts       случайные дефолты заёмщиков
  src/server/auth.ts                 (+ администратор, режим просмотра, номер сессии)
  src/server/throttle.ts             ограничение попыток входа
  src/server/http.ts                 (+ withAdmin, защита записи в режиме просмотра)
  src/server/admin.ts                игры, команды, пароли, ход игры, настройки, события, журнал (работа с базой)
  src/server/admin-inputs.ts         строгий разбор ввода администратора
  src/server/admin-views.ts          таблица банков, описание событий, журнал для показа
  src/lib/admin-types.ts             формы ответов админского API (для клиента)
  src/app/api/admin/**/route.ts      маршруты администратора
  src/app/admin/**                   страницы: вход, игры, панель игры, настройки, события, журнал
  src/components/admin/*             AdminShell, таблица банков, поля настроек, формы событий
  tests/…                            см. задачи (tests/admin/*, tests/api/admin-*.test.ts, tests/ui/admin-*.test.ts)
```

## Общие контракты

```ts
// src/engine/gameOptions.ts
export interface GameOptions { randomDefaults: boolean; autoInspection: boolean; showRating: boolean }
export function defaultOptions(): GameOptions;                       // { randomDefaults: false, autoInspection: true, showRating: true }
export function mergeOptions(base: GameOptions, patch: unknown): GameOptions;   // только известные булевы ключи; остальное игнорируется
// GameContext получает поле options: GameOptions; MeResponse.game получает showRating: boolean

// src/engine/settings.ts  — значения в «экранных» единицах: проценты («16,5»), млрд («2,5»), дни, целые, режим («allow» | «forbid»)
export type SettingUnit = 'percent' | 'billions' | 'days' | 'count' | 'mode';
export interface SettingDef { path: string; label: string; section: string; help: string; unit: SettingUnit; min?: number; max?: number }
export const SETTINGS: SettingDef[];
export interface SettingView extends SettingDef { value: string; defaultValue: string; changed: boolean }
export interface AppliedChange { path: string; label: string; from: string; to: string }
export function describeSettings(cfg: GameConfig): SettingView[];
export function applySettings(cfg: GameConfig, changes: Record<string, string>):
  { ok: true; config: GameConfig; applied: AppliedChange[] } | { ok: false; errors: { path: string; message: string }[] };
export function configDiff(base: GameConfig, next: GameConfig): Record<string, unknown>;  // mergeConfig(base, diff) ≡ next

// src/engine/randomDefaults.ts
export function pickRandomDefaults(ctx: GameContext, day: Day, already: ReadonlySet<string>): string[];   // id заёмщиков

// src/engine/operations.ts (+)
export function declineOffer(bank: BankState, ctx: GameContext, offerId: string): { ok: true } | { ok: false; blockers: Blocker[] };

// src/server/auth.ts (+)
export interface Session { bankId: string; gameId: string; viewer?: boolean; epoch?: number }
export function adminConfigured(): boolean;                                   // ADMIN_PASSWORD задан и ≥ 8 знаков
export function checkAdminPassword(plain: string): boolean;                   // постоянное время
export function signAdminSession(secret: string, ttlSeconds?: number): Promise<string>;
export function verifyAdminSession(token: string, secret: string): Promise<boolean>;
export function adminCookie(token: string | null, opts?: { secure?: boolean }): string;     // cookie «banker_admin»
export function readAdminToken(cookieHeader: string | null): string | null;
// src/server/http.ts (+)
export function withAdmin(handler: (a: { req: Request; sql: Sql }) => Promise<Response>): (req: Request, ctx?: { params: Promise<Record<string, string>> }) => Promise<Response>;
export function withBank(handler, opts?: { write?: boolean }): …;               // write:true → сессия «только чтение» получает 403 viewer_readonly

// src/server/throttle.ts
export function throttleKey(kind: 'team' | 'admin', name: string, req: Request): string;
export function checkThrottle(sql: Sql, key: string): Promise<{ blocked: false } | { blocked: true; retryAfterSec: number }>;   // 10 неудач за 10 минут
export function recordFailure(sql: Sql, key: string): Promise<void>;
export function clearFailures(sql: Sql, key: string): Promise<void>;

// src/server/admin.ts (все функции — одна транзакция, отказ → исключение GameStateError/NotFoundError/понятное сообщение)
export function listGames(sql: Sql): Promise<AdminGameRow[]>;
export function createGameWithTeams(sql: Sql, p: { name: string; totalDays: number; teams: string[] }): Promise<{ gameId: string; teams: { bankId: string; name: string; password: string }[] }>;
export function addTeam(sql: Sql, gameId: string, name: string): Promise<{ bankId: string; name: string; password: string }>;
export function resetTeamPassword(sql: Sql, bankId: string): Promise<{ password: string }>;            // + banks.session_epoch + 1
export function setLessonEnd(sql: Sql, gameId: string, minutesFromNow: number | null): Promise<void>;
export function setGameOptions(sql: Sql, gameId: string, patch: unknown): Promise<GameOptions>;
export function advanceBatch(sql: Sql, gameId: string, targetDay: number, maxDays: number): Promise<{ closedDays: number[]; currentDay: number; done: boolean }>;
export function getSettings(sql: Sql, gameId: string): Promise<SettingsPage>;
export function updateSettings(sql: Sql, gameId: string, changes: Record<string, string>, author: string): Promise<{ applied: AppliedChange[] } | { errors: { path: string; message: string }[] }>;
export function updateBorrower(sql: Sql, gameId: string, borrowerId: string, patch: BorrowerPatch, author: string): Promise<void>;
export function listEvents(sql: Sql, gameId: string): Promise<AdminEventRow[]>;
export function queryJournal(sql: Sql, gameId: string, f: JournalFilter): Promise<JournalPage>;
// src/server/admin-views.ts
export function buildAdminBanks(banks: BankState[], ctx: GameContext): AdminBankRow[];
export function describeEvent(ev: unknown, names: { banks: Map<string, string>; borrowers: Map<string, string> }): string;
```

---

### Task 1: Параметры игры и скрытие рейтинга

**Files:** Create: `banker/src/engine/gameOptions.ts`; Modify: `banker/db/schema.sql`, `src/engine/types.ts`, `src/engine/day.ts`, `src/server/persistence.ts` (`loadGame`), `src/app/api/me/route.ts`, `src/app/api/rating/route.ts`, `src/lib/api-types.ts`, `src/components/Shell.tsx`, `src/app/bank/rating/page.tsx`, `tests/helpers.ts` (`makeCtx` получает `options: defaultOptions()`); Test: `tests/gameOptions.test.ts`, `tests/day-close.test.ts` (+), `tests/api/options.test.ts`, `tests/ui/rating-hidden.test.ts`

**Interfaces:** Produces: `GameOptions`, `defaultOptions`, `mergeOptions` (см. контракты), `GameContext.options`, `MeResponse.game.showRating`; поведение: `autoInspection === false` отключает автоматическую проверку регулятора в `closeDayForGame`; `showRating === false` — `GET /api/rating` отвечает 403 `rating_hidden` («Преподаватель скрыл рейтинг до конца игры»), в меню нет ссылки «Рейтинг», страница `/bank/rating` показывает то же сообщение.

- [ ] **Step 1: Падающие тесты.** `gameOptions.test`: умолчания `{false, true, true}`; `mergeOptions` берёт только булевы известные ключи (`{randomDefaults: 'yes', hack: true}` → без изменений). `day-close.test`: банк с двумя нарушениями и `config.inspection.autoProbability = 1` получает внеплановую проверку при `options.autoInspection = true` и не получает при `false`. `api/options.test` (реальная БД): после `update banker.games set options = '{"showRating":false}'` — `/api/rating` → 403 с русским текстом, `/api/me` → `game.showRating === false`, остальные маршруты работают. `ui/rating-hidden.test`: ссылки «Рейтинг» в меню нет; прямой заход на `/bank/rating` показывает сообщение, а не таблицу; при `true` всё как раньше.
- [ ] **Step 2–4:** Run → FAIL → реализовать (схема: `alter table banker.games add column if not exists options jsonb not null default '{}'::jsonb;`; `loadGame` читает `mergeOptions(defaultOptions(), g.options)`) → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): game options and hidden rating`.

### Task 2: Каталог настроек игры

**Files:** Create: `banker/src/engine/settings.ts`; Test: `banker/tests/settings.test.ts`

**Interfaces:** Produces: `SETTINGS`, `describeSettings`, `applySettings`, `configDiff` (контракты). Каталог (≈ 70 параметров, раздел → параметры): **Ставки** (`rates.currentAccount`, `rates.depositRetail.N.rate` и `rates.depositCorp.N.rate` для каждого бакета, `fxDeposit`, `bondIssue`, `interbankRef`, `interbankSpread`, `repo`, `repoHaircut`, `govBase`, `govSlope`, `bondSellSpread`, `emergencyRate`, `emergencyFine`, `extensionPremium`, `violationPremium`) — проценты; **Лимиты привлечения** (`limits.dailyRaise.<инструмент>` — млрд, `capitalInjectionShare`, `minLot` — млрд, `limits.terms.<инструмент>.min|max` — дни); **Нормативы и штрафы** (для шести нормативов: `norms.<имя>.limit` — проценты, `.mode` — `allow|forbid`, `.fine.fixed` — млрд, `.fine.pct` — проценты; `reserveRates.uzs|fx`); **Кредиты и заёмщики** (`loanTypes.<вид>.maxDays|fee`, `pdPerMonth.A…D`, `lgd.<обеспечение>`, `maxRateByRating.A…D`, `opexAnnualRate`, `recoveryRate`); **Регулятор** (`license.carMin|carDays|emergencyDays`, `inspection.autoProbability|fineMultiplier|minViolations`); **Пороги рисков** (`riskThresholds.*`). Значения — строки «экранных» единиц (проценты «16,5», млрд «2,5»); запятая и точка принимаются, пробелы по краям игнорируются.

- [ ] **Step 1: Падающие тесты.** (а) Каждый путь каталога существует в `defaultConfig()`, имеет русскую подпись и подсказку; пути уникальны; `describeSettings(defaultConfig())` — все `changed === false`, значения в читаемых единицах (`rates.repo` → «15», `limits.minLot` → «1», `norms.car.limit` → «12»). (б) `applySettings(cfg, {'rates.repo': '16,5'})` → `config.rates.repo` равно `D('0.165')`, `applied[0]` = `{ path, label, from: '15', to: '16,5' }`, исходный `cfg` не изменён. (в) Отказы с названием поля и русским текстом: неизвестный путь; не число (`'abc'`, `''`, `'1e9'`, `'Infinity'`); выход за границы (`rates.repo = '100'`, `'-1'`, `limits.minLot = '0'`, `norms.car.limit = '1000'`); режим не из `allow|forbid`; дроби больше допустимой точности (5 знаков после запятой у процентов). (г) Перекрёстные проверки: `limits.terms.deposit_retail.min > max` → отказ на поле `min`/`max`; нарушенные бакеты ставок не нужны (редактируются только ставки, не границы). (д) **Всё или ничего:** смесь верного и неверного значений → `ok: false`, ни одно изменение не применено. (е) `configDiff(defaultConfig(), applied.config)` содержит только изменённое и `mergeConfig(defaultConfig(), diff)` даёт тот же конфиг (включая массивы ставок: изменение одного бакета возвращает массив целиком); пустое изменение → `{}`. (ж) свойство: для 200 случайных допустимых наборов значений `describeSettings(applySettings(…).config)` возвращает то, что задали (круговой обход).
- [ ] **Step 2–4:** Run → FAIL → реализовать (границы `min/max` каждого параметра — в каталоге; точное разбиение «экранные единицы → Decimal» — только через `D()` и целочисленную арифметику, без `Number`) → PASS. **Commit** `feat(banker): game settings catalogue with validation`.

### Task 3: Случайные дефолты заёмщиков

**Files:** Create: `banker/src/engine/randomDefaults.ts`; Modify: `banker/src/server/service.ts` (`triggerEvent` делится на общую часть `applyEventAndSave`, `closeDay` вызывает случайные дефолты); Test: `banker/tests/randomDefaults.test.ts`, `banker/tests/db/random-defaults.test.ts`

**Interfaces:** Produces: `pickRandomDefaults(ctx, day, already)`: заёмщик попадает в список, если `rand01(ctx.seed, day, 'default:'+id) < pdPerMonth[rating] / daysInMonth`; уже упавшие (`already`) пропускаются. В `closeDay` при `ctx.options.randomDefaults` перед закрытием банков для каждого выбранного вызывается событие `borrower_default` (в той же транзакции, запись в `events` с `params.auto = true`); при выключенном параметре — ничего не меняется.

- [ ] **Step 1: Падающие тесты.** Чистые: результат зависит только от `(seed, day, id)` (два вызова одинаковы); при `pdPerMonth.D = 30` D-заёмщик выбирается каждый день, A при 0,003 — не чаще ожидаемого (за 3000 «дней» доля в пределах ±40% от 0,001); `already` исключает. БД (реальный Postgres): игра с `options.randomDefaults = true` и `pdPerMonth.D = '30'`: первое закрытие дня создаёт ровно по одному событию `borrower_default` на каждого D-заёмщика (`params.auto === true`), у банков-кредиторов кредиты этих заёмщиков в статусе `defaulted`, новости есть; второе закрытие дня их не повторяет; при `randomDefaults = false` событий нет; баланс сходится (`verifyRoundBalance`).
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): optional random borrower defaults`.

### Task 4: Отклонить предложение крупного вкладчика

**Files:** Modify: `banker/src/engine/operations.ts` (`declineOffer`), `src/server/inputs.ts` (`parseDeclineInput`), `src/server/service.ts` (`declineOfferFor`), `src/app/bank/raise/page.tsx` (кнопка «Отклонить»); Create: `banker/src/app/api/bank/offers/decline/route.ts`; Test: `banker/tests/offers.test.ts`, `tests/api/offers-decline.test.ts`, `tests/ui/raise.test.ts` (+)

**Interfaces:** Produces: `declineOffer(bank, ctx, offerId)` — меняет `offer.status` на `declined`, помечает `offersTouched`; отказы: игра не идёт (`game_not_running`), нет такого (`offer_not_found`), уже не открыто (`offer_not_open`). `declineOfferFor(sql, { bankId, offerId }): Promise<{ status: 'declined' } | { blockers: Blocker[] }>` — блокировка банка, повтор безопасен (уже отклонённое → тот же ответ `declined`). `POST /api/bank/offers/decline { offerId }` → 200 `{ status: 'declined' }` | 422 с причиной; режим просмотра → 403.

- [ ] **Step 1: Падающие тесты.** Движок: открытое предложение → `declined`, деньги и календарь не изменились; принять отклонённое нельзя (`offer_not_open`); чужой/несуществующий id → `offer_not_found`; на паузе → `game_not_running`. API (БД): 200 и предложение пропало из `/api/bank/instruments`; повтор → 200; чужое предложение (банк Б) от банка А → 422 `offer_not_found`, у Б статус `open`; мусорное тело/лишние поля → 400. UI: на странице «Привлечь деньги» у карточки предложения две кнопки «Принять» и «Отклонить»; «Отклонить» убирает карточку, на главной предложения тоже нет; двойной клик — без ошибки.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): decline a big-depositor offer`.

### Task 5: Вход администратора, сессии и режим «только чтение»

**Files:** Modify: `banker/src/server/auth.ts` (`findBankForLogin` возвращает и `epoch`), `src/app/api/login/route.ts` (подписывает сессию с `epoch`), `src/server/http.ts`, `db/schema.sql` (`alter table banker.banks add column if not exists session_epoch int not null default 0;`), маршруты записи игрока (`bank/commit`, `market/{place,take,cancel}`, `bank/offers/decline`: `withBank(…, { write: true })`); Create: `banker/src/app/api/admin/{login,logout,me}/route.ts`; Test: `banker/tests/admin-auth.test.ts`, `tests/api/admin-login.test.ts`

**Interfaces:** Produces: функции `auth.ts` и `http.ts` из контрактов; cookie администратора `banker_admin` (HttpOnly, SameSite=Lax, 12 часов); `signSession` принимает `viewer` (срок 2 часа) и `epoch`; `withBank` проверяет, что `epoch` в токене равен `banks.session_epoch` (иначе 401), и при `{ write: true }` отвечает 403 `viewer_readonly` («Вы смотрите банк как администратор: операции недоступны») для сессий просмотра. `POST /api/admin/login { password }` → 200 `{ ok: true }` + cookie | 401 «Неверный пароль» | 503 «Вход администратора не настроен: задайте ADMIN_PASSWORD (не короче 8 знаков)» | 400 на мусор; `GET /api/admin/me` → 200 `{ ok: true }` | 401.

- [ ] **Step 1: Падающие тесты.** Юнит: `checkAdminPassword` — верный/неверный/пустой/очень длинный (10 000 знаков → false, без падения); без `ADMIN_PASSWORD` и с коротким — `adminConfigured() === false` и любой пароль отвергается; токен администратора и токен игрока не взаимозаменяемы (каждый проходит только свою проверку); просроченный и подделанный токены → отказ. API (БД): коды и тексты входа; `withAdmin`-маршрут без cookie, с cookie игрока, с cookie просмотра → 401; cookie администратора не открывает `/api/bank/*` (401); сессия просмотра читает `GET /api/bank/overview`, `calendar`, `rating` и делает `POST /api/bank/preview`, но `commit`, `market/place|take|cancel`, `offers/decline` → 403 `viewer_readonly` и в базе ничего не изменилось; увеличение `banks.session_epoch` → прежняя cookie игрока даёт 401; обычный вход после этого работает и получает новый номер.
- [ ] **Step 2–4:** Run → FAIL → реализовать (сравнение пароля — по `sha256` обоих значений через `timingSafeEqual`) → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): admin login, viewer sessions and session epoch`.

### Task 6: Ограничение попыток входа

**Files:** Create: `banker/src/server/throttle.ts`; Modify: `banker/db/schema.sql` (`login_attempts(key text not null, at timestamptz not null default now())` + индекс по `(key, at)`), `src/app/api/login/route.ts`, `src/app/api/admin/login/route.ts`; Test: `banker/tests/api/throttle.test.ts`

**Interfaces:** Produces: `throttleKey`, `checkThrottle`, `recordFailure`, `clearFailures` (контракты). Ключ команды — `team:<название в нижнем регистре>|<первый адрес из x-forwarded-for или 'local'>`, администратора — `admin|<адрес>`. 10 неудачных попыток за 10 минут блокируют ключ; ответ — 429 `too_many_attempts`: «Слишком много попыток входа. Подождите N мин и попробуйте снова.» (N — округление вверх); успешный вход очищает ключ; блокировка не зависит от того, верен ли пароль; строки старше часа удаляются при проверке.

- [ ] **Step 1: Падающие тесты.** (БД) 10 неверных паролей команды → 11-я попытка с верным паролем даёт 429 и текст с числом минут; другой адрес или другая команда не заблокированы; после «состаривания» записей на 11 минут (`update … set at = at - interval '11 minutes'`) верный пароль входит и очищает счётчик; успех до исчерпания лимита очищает счётчик; то же для администратора; ответ 429 не раскрывает, существует ли команда; параллельные 20 неверных попыток не дают 500.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): login throttling for teams and admin`.

### Task 7: Игры, команды и пароли (API)

**Files:** Create: `banker/src/server/admin.ts`, `src/server/admin-inputs.ts`, `src/lib/admin-types.ts`, `src/app/api/admin/games/route.ts`, `src/app/api/admin/games/[gameId]/teams/route.ts`, `src/app/api/admin/banks/[bankId]/password/route.ts`; Test: `banker/tests/api/admin-games.test.ts`

**Interfaces:** Produces: `listGames`, `createGameWithTeams`, `addTeam`, `resetTeamPassword` (контракты); `AdminGameRow = { id, name, status, day, totalDays, teams: number, lessonEnd: string | null, createdAt: string }`. Пароль — 6 знаков из алфавита без похожих символов (`abcdefghjkmnpqrstuvwxyz23456789`), `crypto.randomBytes`. Ограничения: 1–40 команд, имя команды 1–40 знаков (пробелы по краям срезаются, повторы без учёта регистра отвергаются), `totalDays` 5–120, название игры 1–80. `GET /api/admin/games` → список (свежие сверху); `POST /api/admin/games {name,totalDays,teams[]}` → 201 `{ gameId, teams:[{bankId,name,password}] }`; `POST /api/admin/games/{id}/teams {name}` → 201 (только в черновике, иначе 409 «Команды можно добавлять только до начала игры»); `POST /api/admin/banks/{id}/password` → 200 `{ password }`.

- [ ] **Step 1: Падающие тесты** (БД, все маршруты без cookie администратора → 401): создание игры с тремя командами — игра в черновике, у каждой команды стартовый банк (баланс сходится, `verifyRoundBalance`), пароли разные, в базе только хэши (пароль нигде не лежит открытым текстом: проверка по всем текстовым столбцам); вход команды с выданным паролем работает; повтор названия (в т.ч. «альфа»/«Альфа») → 400; пустой список, 41 команда, `totalDays = 4`, мусор → 400; добавление команды в идущую игру → 409; смена пароля: новый работает, старый — нет, прежняя cookie команды даёт 401 (`session_epoch`), вход под новым паролем открывает свежую сессию; несуществующий банк → 404; список игр показывает число команд и статус.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): admin games, teams and passwords API`.

### Task 8: Ход игры: старт, пауза, день, переход, таймер, параметры, проверка баланса, закрытие раунда (API)

**Files:** Modify: `banker/src/server/admin.ts` (`advanceBatch`, `setLessonEnd`, `setGameOptions`), `src/server/admin-inputs.ts`; Create: `banker/src/app/api/admin/games/[gameId]/{start,pause,resume,close-day,advance,lesson-timer,options,verify-balance,close-round}/route.ts`; Test: `banker/tests/api/admin-flow.test.ts`

**Interfaces:** Produces: все маршруты `POST` (кроме `GET [gameId]`) с `withAdmin`; `start` → `startGame`; `pause`/`resume` → `setPaused`; `close-day { expectedDay }` → `closeDay` → 200 `{ closedDay, currentDay }` | 409 `stale_day`; `advance { targetDay }` → `advanceBatch(…, maxDays = 3)` → 200 `{ closedDays, currentDay, done }` (UI вызывает, пока `done` не станет `true`); `lesson-timer { minutes: 1…240 | null }`; `options { randomDefaults?, autoInspection?, showRating? }` → 200 с итоговыми параметрами; `verify-balance` → `{ ok, banks:[{ name, diff, subledgerDiffs }] }`; `close-round` → `closeRound` → 200 `{ ranking }` | 409 с русским текстом (не все дни закрыты / баланс не сходится — с описанием банка).

- [ ] **Step 1: Падающие тесты** (БД): полный цикл «черновик → старт → день 1 → пауза → операции игроков отвечают 422 «Игра на паузе» → продолжить → закрыть день → …»; `close-day` с устаревшим `expectedDay` → 409; **два одновременных `close-day` с одним `expectedDay`** → ровно один 200 и один 409, закрыт один день; `advance { targetDay: 7 }` за три вызова закрывает дни 1–6 и возвращает `done: true` на третьем; `advance` назад / за пределы игры → 400; повторный вызов после `done` безопасен; `lesson-timer` задаёт конец занятия (`/api/me` показывает `lessonEnd`, `null` убирает); `options` меняет только известные булевы ключи, остальное → 400, изменения видны в `/api/me.game.showRating`; `verify-balance` в нормальной игре `ok: true`; искусственно испорченная проводка (в тесте напрямую: лишняя строка одной стороны проводки отвергается ограничением БД, поэтому порча — изменение суммы сделки без проводки) → `ok: false` с названием банка и разницей, `close-round` → 409 и игра не завершена; после всех дней и `close-round` статус `finished`, итоговый рейтинг упорядочен по прибыли, банк без лицензии внизу с `rank: null`; `start` без команд → 409; всё без cookie администратора → 401; мусорные тела → 400.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): admin game flow API`.

### Task 9: Таблица банков и «зайти в банк»

**Files:** Create: `banker/src/server/admin-views.ts`, `banker/src/app/api/admin/games/[gameId]/route.ts` (`GET`), `banker/src/app/api/admin/games/[gameId]/banks/[bankId]/view/route.ts`; Modify: `src/lib/admin-types.ts`; Test: `banker/tests/admin-views.test.ts`, `tests/api/admin-dashboard.test.ts`

**Interfaces:** Produces: `AdminBankRow = { id, name, status: 'active' | 'revoked', traffic: Level, capital: Money, monthProfit: Money, totalProfit: Money, deposits: Money, loans: Money, freeCash: Money, violations: number, fines: Money, nextGap: { day: number; dayLabel: string; shortfall: Money } | null, norms: { key: string; label: string; ok: boolean }[] }`; `buildAdminBanks(banks, ctx)`: светофор — красный, если лицензия отозвана или ближайший разрыв в пределах 7 дней или ≥ 2 нарушений; жёлтый — одно нарушение или разрыв позже; иначе зелёный; значения берутся из тех же функций, что экраны игрока (`dashboard`, `earningsReport`, `computeNorms`, `findGaps(forecastCash(…))`, `EXP_FINES`). `GET /api/admin/games/{id}` → `{ game: AdminGameRow & { options, lessonEnd }, banks: AdminBankRow[] }` (404 для несуществующей игры). `POST …/banks/{bankId}/view` → 200 `{ redirect: '/bank' }` + cookie игрока в режиме просмотра (2 часа); банк из другой игры → 404.

- [ ] **Step 1: Падающие тесты.** Юнит: сценарий ТЗ (деньги 20 млрд, облигации 90 млрд, депозит 100 млрд/21 день, кредит 100 млрд/26 дней) → `nextGap = { day: 21, shortfall: '80000000000.00' }` и светофор красный; здоровый стартовый банк → зелёный, `nextGap === null`; банк с отозванной лицензией — красный и `status: 'revoked'`; значения таблицы совпадают с данными `/api/bank/overview` того же банка (капитал, прибыль, свободные деньги). API (БД): таблица из 25 команд строится за разумное время (< 8 с); без cookie администратора → 401; «зайти в банк»: cookie просмотра открывает `/api/bank/overview` именно этого банка, а `commit` → 403; чужая игра → 404.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): admin banks table and viewer entry`.

### Task 10: Настройки игры и профили заёмщиков (API)

**Files:** Modify: `banker/src/server/admin.ts` (`getSettings`, `updateSettings`, `updateBorrower`), `src/server/admin-inputs.ts`; Create: `banker/src/app/api/admin/games/[gameId]/settings/route.ts` (`GET`, `PATCH`), `…/[gameId]/borrowers/[borrowerId]/route.ts` (`PATCH`); Test: `banker/tests/api/admin-settings.test.ts`

**Interfaces:** Consumes: `describeSettings`, `applySettings`, `configDiff` (Task 2). Produces: `SettingsPage = { settings: SettingView[]; borrowers: BorrowerSetting[]; options: GameOptions; fxRate: string; log: SettingsLogRow[] }`, `BorrowerSetting = { id, name, sector, rating: 'A'|'B'|'C'|'D', demandLimit: string (млрд), maxRatePercent: string }`, `BorrowerPatch = { rating?, demandLimitBn?, maxRatePercent? }`, `SettingsLogRow = { id, day, author, items: AppliedChange[], createdAt }`. `PATCH settings { changes: { [path]: string } }` → 200 `{ applied }` | 400 `{ error, errors:[{path,message}] }`. Запись `settings_log`: `changes = { author: 'admin', items }`, `day = games.current_day`. Профиль заёмщика: рейтинг A–D, лимит спроса 0–10 000 млрд, максимальная ставка 1–100 %; изменение пишется в журнал настроек как `borrower.<id>.<поле>`.

- [ ] **Step 1: Падающие тесты** (БД): `GET` отдаёт все параметры каталога со значениями и «изменено» (после правки — `changed: true`) и 20 заёмщиков; `PATCH {'rates.repo':'16,5'}` → 200, в `games.config` — только это изменение, в `settings_log` — строка с днём, автором и из/в; **действует на новые операции:** до правки предпросмотр РЕПО на 7 дней показывает ставку 15%, после — 16,5%, а уже открытая сделка РЕПО сохраняет 15%; **всё или ничего:** `{'rates.repo':'16', 'rates.fxDeposit':'абв'}` → 400 с названием второго поля, `games.config` и `settings_log` не изменились; вредные значения (неизвестный путь, `'-5'`, `'100'`, `'1e9'`, 10 000 знаков, `__proto__`, массив вместо объекта) → 400, не 500; изменение лимита привлечения меняет остаток лимита на экране игрока «Привлечь деньги»; профиль заёмщика: понижение рейтинга и лимита видно в `/api/bank/loan-options`, неверные значения → 400; в завершённой игре правки отвергаются (409); без cookie администратора → 401.
- [ ] **Step 2–4:** Run → FAIL → реализовать (в транзакции: блокировка игры, чтение конфига, `applySettings`, запись `configDiff` и журнала) → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): admin settings and borrower profiles API`.

### Task 11: События администратора (API)

**Files:** Modify: `banker/src/server/admin-inputs.ts` (`parseEventInput`), `src/server/admin-views.ts` (`describeEvent`), `src/server/admin.ts` (`listEvents`); Create: `banker/src/app/api/admin/games/[gameId]/events/route.ts` (`GET`, `POST`); Test: `banker/tests/api/admin-events.test.ts`

**Interfaces:** Produces: `parseEventInput(json: unknown, known: { bankIds: Set<string>; borrowerIds: Set<string> }): Parsed<GameEvent>` — восемь событий и их параметры: `mass_withdrawal { share: 1–100 % → доля, bankIds[] (≥1) }`, `borrower_default { borrowerId }`, `crisis { severity: 1|2|3 }`, `rate_hike { deltaPercent: −10…+10, не 0 }`, `fx_change { newRate: 1 000…1 000 000 }`, `big_depositor { bankId, amountBn, termDays 7–60, ratePercent, expiresDay ≥ текущий день }`, `early_repayment { borrowerId, bankIds? }`, `inspection { bankIds[] (≥1) }`; в JSON запроса — `{ type, ...параметры в экранных единицах }`, лишние поля отвергаются. `AdminEventRow = { id, day, type, title: string, description: string, auto: boolean, createdAt }`. `POST` → `triggerEvent` → 201 `{ newsCount }`; `GET` → список (новые сверху), `description` — понятное описание из `describeEvent` («Массовое снятие: 10% вкладов у банков «Альфа», «Бета»»).

- [ ] **Step 1: Падающие тесты** (БД): каждое из восьми событий через API меняет ожидаемое — `rate_hike` сдвигает `games.market`, `fx_change` пишет `fx_rate`, `mass_withdrawal` уменьшает депозиты выбранного банка и не трогает другие, `borrower_default` переводит кредиты заёмщика в `defaulted`, `crisis` ставит `market.crisis`, `big_depositor` создаёт предложение у выбранного банка (видно в `/api/bank/instruments`), `early_repayment` возвращает деньги, `inspection` пишет нарушения; новость появляется у игроков; событие записано в `events` и в `GET` с русским описанием; **отказы:** событие в черновике и в завершённой игре → 409, банк другой игры в `bankIds` → 400, неизвестный заёмщик → 400, `share = 0`/`101`/`'abc'`, `severity: 4`, `newRate: -5`, `amountBn: 0`, лишнее поле, массив вместо объекта → 400 (и в базе ничего не изменилось); два одинаковых запроса подряд применяются дважды (событие — действие преподавателя, не идемпотентная операция) — это зафиксировано тестом и описано в README; баланс сходится после всех событий.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): admin events API`.

### Task 12: Журнал операций и проверка баланса (API)

**Files:** Modify: `banker/src/server/admin.ts` (`queryJournal`); Create: `banker/src/app/api/admin/games/[gameId]/journal/route.ts` (`GET`); Test: `banker/tests/api/admin-journal.test.ts`

**Interfaces:** Produces: `JournalFilter = { bankId?: string; group?: 'all' | 'player' | 'payments' | 'fines' | 'system'; fromDay?: number; toDay?: number; text?: string; before?: number; limit?: number }` (`limit` 1–200, по умолчанию 100; `text` ≤ 60 знаков, поиск без учёта регистра по описанию), `JournalPage = { rows: JournalRow[]; nextBefore: number | null }`, `JournalRow = { seq: number; day: number; bankId: string; bankName: string; kind: string; kindLabel: string; memo: string; cash: Money | null; amount: Money }` (`cash` — изменение денег, `amount` — сумма проводки по дебету). Группы: `player` — открытие сделок, покупка/продажа облигаций, взносы, погашение кредитов и т.п. (те же виды, что в «Истории» игрока, плюс межбанковские сделки); `payments` — платежи по календарю; `fines` — штрафы; `system` — начисления, переоценки, резервы, расходы. Страницы — по убыванию `seq`, курсор `before`.

- [ ] **Step 1: Падающие тесты** (БД): после нескольких операций двух банков журнал содержит их всех, по убыванию; фильтр банка показывает только его записи; `group=player` не содержит начислений; `group=fines` — только штрафы; диапазон дней; поиск «депозит» находит только подходящее; курсор: две страницы по 5 строк не пересекаются и вместе покрывают первые 10; пустая игра → `rows: []`, `nextBefore: null`; банк другой игры в фильтре → 400; `limit=1000`, `before=abc`, `text` из 61 знака → 400; без cookie администратора → 401; `kindLabel` — русский для всех видов, встречающихся в игре (нет «accrual», «open_loan» и т.п.).
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): admin journal API`.

### Task 13: Страницы администратора: вход, список игр, создание игры

**Files:** Create: `banker/src/app/admin/layout.tsx` (серверная проверка cookie → `redirect('/admin/login')`), `src/app/admin/login/page.tsx`, `src/app/admin/page.tsx`, `src/components/admin/AdminShell.tsx` (шапка: «Панель преподавателя», «Выйти», тема), `src/components/admin/PasswordsCard.tsx`; Modify: `src/app/globals.css`; Test: `banker/tests/ui/admin-games.test.ts`

**Interfaces:** Produces: `/admin/login` (поле «Пароль», ошибка словами, сообщение «вход не настроен» при 503, сообщение о блокировке при 429); `/admin` — список игр (название, статус словом, «День N из M», число команд, ссылка «Открыть») и форма «Новая игра»: название, число дней, список команд (по одной в строке), «Создать»; после создания — карточка паролей (`PasswordsCard`: таблица «Команда — Пароль», кнопки «Скопировать всё» и «Печать», предупреждение «Пароли показываются один раз»); при обновлении страницы паролей уже нет.

- [ ] **Step 1: Падающие тесты** (Playwright, `startApp({ env: { ADMIN_PASSWORD: … } })`): неверный пароль — ошибка словами без перехода; верный → `/admin`; `/admin` без входа → `/admin/login`; игрок (cookie команды) на `/admin` → вход администратора; без `ADMIN_PASSWORD` — понятное сообщение; создание игры с тремя командами → карточка паролей с тремя строками, после перезагрузки пароли недоступны, игра появилась в списке в статусе «Черновик»; пароль из карточки действительно входит на странице игрока; ошибки формы (пусто, повтор названий, 41 команда) показаны у поля; «Выйти» работает; пустой список игр — «Игр пока нет»; ширина 375 px — без прокрутки вбок.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): admin login and games list pages`.

### Task 14: Панель игры: управление ходом и таблица банков

**Files:** Create: `banker/src/app/admin/games/[gameId]/page.tsx`, `src/components/admin/{GameControls,BanksTable}.tsx`; Modify: `src/components/Shell.tsx` (в режиме просмотра — плашка «Вы смотрите банк «…» как администратор. Операции недоступны» и кнопка «Вернуться в панель»); `src/lib/api-types.ts` (`MeResponse.viewer: boolean`); Test: `banker/tests/ui/admin-panel.test.ts`

**Interfaces:** Produces: страница `/admin/games/[gameId]`: шапка игры (название, статус словом, «День N из M»), кнопки по состоянию — «Начать игру», «Следующий день», «Перейти к дню…» (поле + кнопка, прогресс «Закрыто дней: k из n», продолжение при обрыве), «Пауза»/«Продолжить», «Таймер занятия» (минуты, «Сбросить»), «Проверить баланс» (результат по банкам), «Закрыть раунд» (итоговый рейтинг); подтверждение действий окном «Закрыть день N? Это нельзя отменить» с кнопками; параметры игры (три переключателя с пояснением: случайные дефолты, автопроверки регулятора, показывать рейтинг игрокам); таблица банков (колонки из `AdminBankRow`, сортировка кликом по заголовку, светофор значком и словом, «Зайти в банк» → `view` → `/bank`, «Сменить пароль» → карточка с новым паролем один раз, «Добавить команду» в черновике); обновление каждые 5 с.

- [ ] **Step 1: Падающие тесты** (Playwright): полный цикл игры из браузера — начать → день 1 → «Следующий день» (окно подтверждения; «Отмена» не закрывает) → пауза (игрок на странице видит «Игра на паузе») → продолжить → «Перейти к дню 5» (дни 1–4 закрыты, прогресс виден) → проверка баланса «Всё сходится» → таймер «45 минут» виден игроку в шапке; **двойной клик** «Следующий день» → закрыт один день; две вкладки администратора, закрывающие один и тот же день, → у второй сообщение «День уже закрыт», а не ошибка сервера; сортировка таблицы по прибыли меняет порядок; светофор красный у банка с разрывом (искусственный платёж в тесте) со словом «нужно решение»; «Зайти в банк» открывает экраны игрока с плашкой, кнопка «Подтвердить» на «Привлечь деньги» даёт сообщение «операции недоступны», «Вернуться в панель» ведёт обратно; «Сменить пароль» показывает новый один раз, старый пароль больше не входит; переключатель «Показывать рейтинг» скрывает рейтинг у игрока; закрытие раунда после всех дней показывает итоговый рейтинг; 25 команд — таблица на 375 px прокручивается внутри своей рамки, страница — нет.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): admin game panel with controls and banks table`.

### Task 15: Страница настроек

**Files:** Create: `banker/src/app/admin/games/[gameId]/settings/page.tsx`, `src/components/admin/SettingField.tsx`; Test: `banker/tests/ui/admin-settings.test.ts`

**Interfaces:** Produces: страница с разделами (ставки, лимиты, нормативы и штрафы, кредиты, регулятор, пороги рисков), у каждого параметра — подпись, единица («%», «млрд сумов», «дней»), значение по умолчанию и пометка «изменено», подсказка «Что это значит?»; кнопка «Сохранить изменения» отправляет только изменённые поля; ошибки — под полем; блок «Заёмщики» (рейтинг, спрос, максимальная ставка); блок «Журнал изменений» (день, автор, что было → что стало); «Вернуть к значению по умолчанию» для одного поля.

- [ ] **Step 1: Падающие тесты** (Playwright): изменение ставки РЕПО на «16,5» → «Сохранено», в журнале запись «Ставка РЕПО: 15% → 16,5%», игрок видит новую ставку в «Привлечь деньги» через опрос; неверное значение (`abc`, `100`) → ошибка под полем, ничего не сохранено, остальные введённые значения остаются в форме; изменение двух полей одним нажатием — один пакет в журнале; «Вернуть к умолчанию»; смена рейтинга заёмщика и спроса видна в «Выдать кредит»; параметры нормативов: режим «запрещено» для крупного риска → игроку отказ при операции (текст из движка); страница на 375 px без прокрутки вбок; поля имеют имена.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): admin settings page`.

### Task 16: Страница событий

**Files:** Create: `banker/src/app/admin/games/[gameId]/events/page.tsx`, `src/components/admin/EventForm.tsx`; Test: `banker/tests/ui/admin-events.test.ts`

**Interfaces:** Produces: восемь карточек событий с простыми описаниями и формами параметров (банки — флажки «Все» и по одному; заёмщик — список; проценты; млрд; дни), кнопка «Применить» с подтверждением «Это изменит всех выбранных игроков»; список проведённых событий (день, название, описание, «автоматически» для случайных дефолтов); результат «Готово: игроки получили N новостей».

- [ ] **Step 1: Падающие тесты** (Playwright, администратор + две страницы игроков): «Крупный вкладчик» для «Альфы» → у «Альфы» через опрос появляется карточка предложения, у «Беты» нет; «Повышение ставок +2%» → у обоих новость; «Изменение курса доллара» → курс в данных игрока изменился; «Массовое снятие 10%» для «Беты» → её депозиты меньше, у «Альфы» без изменений; «Проверка регулятора» → у банков с нарушениями появляется штраф; в списке проведённых — все применённые события с описанием; ошибки (доля 0, не выбрано ни одного банка) показаны у формы, событие не применено; черновая игра — кнопки неактивны с пояснением «Начните игру»; 375 px без прокрутки вбок.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): admin events page`.

### Task 17: Страница журнала и проверки баланса

**Files:** Create: `banker/src/app/admin/games/[gameId]/journal/page.tsx`, `src/components/admin/JournalTable.tsx`; Test: `banker/tests/ui/admin-journal.test.ts`

**Interfaces:** Produces: фильтры (банк, группа «Все / Операции игроков / Платежи / Штрафы / Служебные», дни «с … по …», поиск), таблица (день, банк, что произошло, сумма, деньги ±), «Показать ещё» по курсору, кнопка «Проверить баланс всех банков» (результат словами: «Всё сходится» или «У банка «X» не сходится на …»), вкладки «Журнал» и «Изменения настроек и события» (общая лента по дням).

- [ ] **Step 1: Падающие тесты** (Playwright): после операций игроков — записи видны, фильтр банка и группы работают, поиск, «Показать ещё» подгружает без повторов; пустая игра — «Записей нет»; проверка баланса — «Всё сходится»; лента «Изменения и события» содержит и правку настроек, и событие; нет технических слов («accrual», «open_», «ACCRUED») в видимом тексте; 375 px без прокрутки вбок (таблица внутри рамки).
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): admin journal page`.

### Task 18: Доступность, язык и адаптивность страниц администратора

**Files:** Create: `banker/tests/ui/audit.ts` (проверки из `polish.test.ts` — прокрутка, имена, контраст, Tab и фокус, термины, «undefined» — выносятся в общий модуль), `banker/tests/ui/admin-polish.test.ts`; Modify: `banker/tests/ui/polish.test.ts` (использует общий модуль), `banker/src/app/globals.css` и компоненты по результатам; Test: те же файлы

**Interfaces:** Produces: `tests/ui/audit.ts` экспортирует `pageAudit` (как в `polish.test.ts`) и `auditPage(page, { allowAbbr?: boolean })`.

- [ ] **Step 1: Падающий тест** по всем страницам `/admin/*` (вход, список игр с созданной игрой, панель игры с банком-разрывом и открытыми карточками паролей, настройки, события, журнал) в светлой и тёмной теме на 1280 и 375 px: нет прокрутки вбок; имена у всех элементов (содержат буквы); контраст ≥ 4,5:1; Tab достигает всех элементов, фокус виден; один `h1` и один `main`; нет «undefined/NaN/null»; английские сокращения только в скобках после русского названия.
- [ ] **Step 2–4:** Run → FAIL → исправить найденное (CSS и разметка) → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): admin pages accessibility and layout audit`.

### Task 19: Сквозной сценарий преподавателя и скриншоты

**Files:** Create: `banker/tests/ui/admin-journey.test.ts`; `docs/screenshots/admin-*.png` (по запросу, `BANKER_SCREENSHOTS=1`); Modify: `banker/package.json` (скрипт `screenshots` запускает и `admin-journey`)

- [ ] **Step 1: Падающий тест всего занятия** (Playwright, три «окна»): преподаватель входит, создаёт игру «Занятие» с командами «Альфа» и «Бета», запоминает пароли → начинает игру → две команды входят своими паролями → «Альфа» привлекает 100 млрд на 21 день, «Бета» размещает заявку на рынке, «Альфа» её принимает → преподаватель меняет ставку РЕПО (новая ставка видна игроку), запускает «Повышение ставок +1%» (новость у обоих) и «Крупный вкладчик» для «Беты» (она отклоняет предложение) → «Перейти к дню 21» (3 прохода), у «Альфы» в календаре разрыв, она закрывает его → «Перейти к дню 31» → проверка баланса «Всё сходится» → «Закрыть раунд»: итоговый рейтинг на панели совпадает с рейтингом игрока и с прибылью по проводкам; журнал содержит операции; в `settings_log` ровно одна запись. Скриншоты ключевых страниц администратора (список игр, панель с таблицей, настройки, события, журнал) — светлая и тёмная темы, 1280 и 375 px — только при `BANKER_SCREENSHOTS=1`.
- [ ] **Step 2–4:** Run → FAIL → исправить найденное → PASS; **осмотреть скриншоты глазами** и исправить дефекты регрессионными тестами; `scripts/check-all.sh`. **Commit** `feat(banker): teacher journey test and admin screenshots`. **Push.**

### Task 20: Завершение этапа 3

- [ ] **Step 1:** `npm run typecheck`, `npm test`, `npm run build`, `TEST_DATABASE_URL=$(scripts/test-db.sh url) scripts/check-all.sh` — всё зелёное; самопроверка по «Review Focus» (каждая из пяти строк указана в журнале решений вместе с тестом, который её доказывает; мутационные проверки защит — доступ администратора, всё-или-ничего в настройках, один закрытый день при двойном нажатии, смена пароля выбрасывает старые входы).
- [ ] **Step 2:** `banker/README.md`: статус «этапы 1–3 готовы», раздел «Как провести занятие» (создать игру → раздать пароли → начать → следить за таблицей → события → закрыть день → проверить баланс → закрыть раунд), список страниц и API администратора, переменная `ADMIN_PASSWORD` (≥ 8 знаков), параметры игры, ограничение попыток входа, «режим просмотра банка», отличия от дизайна; вычеркнуть выполненное из «Пока не реализовано»; журнал решений `docs/superpowers/plans/2026-12-07-banker-phase3-admin.rulings.md`. **Commit** `docs(banker): phase 3 readme and rulings`; **Push**. Завершить навыком finishing-a-development-branch (меню вариантов; PR — только по просьбе).

---

## Самопроверка плана

- **Покрытие §14 и §13:** главная с таблицей банков, сортировкой и «зайти в банк» — Tasks 9, 14; управление игрой (создать, команды и пароли один раз и смена, начать, следующий день, перейти к дню N, пауза, таймер, закрыть раунд, итоговый рейтинг) — Tasks 7, 8, 14; настройки (ставки, лимиты, нормативы и режимы, штрафы, профили заёмщиков, опции, курс — через событие) с записью дня и автора — Tasks 2, 10, 15; события и список проведённых — Tasks 11, 16; журнал с фильтрами и проверка баланса — Tasks 8, 12, 17; вход администратора из `ADMIN_PASSWORD` — Task 5. Хвосты этапа 1–2 из README: случайные дефолты — Task 3, «отклонить» предложение — Task 4, показ конца занятия (таймер) — Tasks 8, 14, видимость рейтинга — Tasks 1, 14, автопроверки как параметр — Tasks 1, 14, подбор паролей — Task 6.
- **Сознательно вне этапа:** несколько раундов в одной игре (раунд = игра; новая игра — кнопка «Новая игра» с теми же названиями команд вводится вручную), демо-игра с автоматическими банками и «Создать демо-игру» (этап 4), инструкция развёртывания (этап 4).
- **Согласованность типов:** `GameOptions`/`mergeOptions` (Task 1) используются в Tasks 3, 8, 14; `applySettings`/`configDiff`/`describeSettings` (Task 2) — в Task 10; `Session.viewer/epoch` и `withBank(…, { write })` (Task 5, он же добавляет `write: true` в маршрут `offers/decline` из Task 4) — в Tasks 7 (смена пароля увеличивает `session_epoch`), 9 (`view`); `AdminBankRow`/`AdminGameRow` (Tasks 7, 9) — в Tasks 13–14; `JournalFilter/JournalPage` (Task 12) — в Task 17.
- **Review Focus:** (1) Tasks 5, 6; (2) Tasks 5–7; (3) Tasks 2, 10; (4) Tasks 8, 11, 14; (5) Tasks 9, 13–18.
