# Этап 3 «Панель преподавателя» — журнал решений

Решения, принятые при выполнении плана `2026-12-07-banker-phase3-admin.md` (по задачам, в порядке выполнения). Это рабочие заметки исполнителя: что было неоднозначно или противоречиво, как это решено и что будет, если решение окажется неверным. Часть записей — на английском (ранние задачи), часть — на русском; смысл один. Журнал собран из ведущегося при работе журнала выполнения, ничего не переписывалось.

## Общие замечания до начала работы

- T1 GameOptions/ctx.options → T3 (random defaults read ctx.options), T8 (setGameOptions/options route), T14 (switches): one type, defined in T1 — Ruling: tests/helpers.makeCtx gets options: defaultOptions() in T1 so all earlier engine tests keep running — cost if wrong: red engine tests, caught by the gate.
- T2 settings catalogue → T10 (getSettings/updateSettings), T15 (UI): T10 consumes describeSettings/applySettings/configDiff exactly as T2 produces them; values travel as display-unit strings ("16,5", "2,5"); configDiff must return whole arrays when any bucket differs because mergeConfig maps arrays element-wise.
- T3 refactors service.triggerEvent into a shared helper; T11 (events API) calls triggerEvent unchanged — the helper keeps triggerEvent's signature and behaviour (phase-1 db tests stay green).
- T4 creates /api/bank/offers/decline with plain withBank; T5 introduces withBank(…, {write:true}) and adds it to every write route including decline — Ruling: plan already lists decline among T5's modified routes.
- T5 Session.epoch + banks.session_epoch → T7 (resetTeamPassword increments it), T6 (login routes): sessions signed before this change carry no epoch — Ruling: a missing epoch means 0, so cookies issued by phase 2 keep working until they expire — cost if wrong: players asked to log in again.
- T5 admin cookie/withAdmin → every /api/admin route (T6–T12); T7's admin.ts is created there and extended by T8, T10, T11, T12 — one module, appended per task.
- T9 AdminBankRow/AdminGameRow (admin-types.ts, first created in T7) → T13/T14; T12 JournalFilter/JournalPage → T17; T11 AdminEventRow → T16; T10 SettingsPage → T15.
- Plan fix recorded: GET /api/admin/games/[gameId] is created in T9 (not T8).

## Решения по задачам

### Задача 1. Параметры игры и скрытие рейтинга

_Коммиты: `2f174fd..3dd589f`._

- the autoInspection-off test lives in tests/events.test.ts next to the existing auto-inspection tests (it reuses their `violating()` fixture) instead of tests/day-close.test.ts — same assertion, better fixture reuse — cost if wrong: none. Rating hidden → 403 rating_hidden «Преподаватель скрыл рейтинг до конца игры.»; the player page shows it as an info card (not an alert) and the menu drops «Рейтинг» (Shell filters on me.game.showRating); a UI test must wait for the menu to load before asserting a link is absent (first draft passed/failed on that race) and a mutation (menu always shows the link) fails it. loadGame merges options strictly (booleans only, unknown keys and non-booleans ignored).
- the full gate exposed a flaky phase-2 test (tests/ui/market.test.ts: after a toast from the previous action the new `waitForSelector('text=Заявка размещена'/'принята')` resolved instantly, and the new order id lookup ran before the order existed) — fixed by waiting for the actual /api/market/place and /api/market/take responses and reading the order id from the place response; 3/3 repeated runs green — cost if wrong: a flaky test again.

### Задача 2. Каталог настроек игры

_Коммиты: `3dd589f..244175d`._

- the catalogue has 100 parameters in six sections; values travel as display-unit strings; percent allows ≤4 decimals, billions ≤3, days/counts integers; bounds are inclusive and live in the catalogue (e.g. rates 0–99 %, minLot 0,001–1000 млрд, norms 0–100 % except reserve/LCR/NSFR 0–1000 %); the two deposit buckets' upToDays are not editable (only their rates); cross-checks: each instrument's term min ≤ max and medium risk threshold ≤ high (the error is attached to the field the admin just changed); a value equal to the current one is not a change; applySettings never mutates its input (copy-on-write along the path); configDiff returns whole arrays because mergeConfig overlays arrays by position. Mutation check: disabling the cross-field check fails the cross-check test (removing the early return after parsing is an equivalent mutation — the final check returns the same errors).

### Задача 3. Случайные дефолты заёмщиков

_Коммиты: `244175d..2c9e7e3`._

- random defaults fire at the START of closeDay (before the banks are closed), in the same transaction, through the same applyEventAndSave helper that triggerEvent now uses (event row gets params.auto = true); a borrower who already has a `borrower_default` event row (manual or automatic) never falls again; probability per day = pdPerMonth[rating] / daysInMonth (uses toNumber, marked float-ok — a probability, not money); the helper keeps triggerEvent's signature so phase-1 db tests stayed green. Mutations: ignoring the already-fallen set and ignoring the game option both fail the db tests.

### Задача 4. Отклонить предложение вкладчика

_Коммиты: `2c9e7e3..426b2cc`._

- declineOffer is a plain engine function (no ledger entry, no OperationInput variant) because nothing financial changes; declining an already declined offer answers 200 {status:'declined'} (service checks first), declining an accepted one answers 422 offer_not_open, someone else's offer 422 offer_not_found («Такого предложения нет.» — the same text as for a missing id, so offers of other banks are not revealed); an expired-but-still-open offer can be declined; the home page keeps only a link to «Привлечь деньги» (decision buttons live on the raise page). Mutation: not marking the offer as touched fails the engine and API tests.

### Задача 5. Вход администратора и режим просмотра

_Коммиты: `426b2cc..389aab9`._

- withAdmin passes `{ req, sql, params }` (Next 16 hands the awaited route params as the second argument of the handler) — a superset of the plan's `{ req, sql }`; verifySession returns `viewer`/`epoch` ONLY when set so phase-2 tests (`toEqual({bankId, gameId})`) are unchanged, while findBankForLogin now returns `epoch` and tests/api/auth-db.test.ts was updated to expect `epoch: 0`; a token with no epoch counts as epoch 0 (cookies from phase 2 keep working); the viewer session lives ≤ 2 h, `sessionCookie` takes `ttl`; admin password check hashes both sides with sha256 + timingSafeEqual (length-independent), a password > 1000 chars is refused with 401 and a body > 10 KB with 413 before any check (no 500); ADMIN_PASSWORD absent or shorter than 8 → 503 for everyone (there is no default password); admin cookie `banker_admin` (12 h) is a different token kind from the player's (claim `adm`, no `bid`) so they cannot be swapped; `preview` stays allowed for viewers (read-only computation), commit/place/take/cancel/decline are `write: true`. Mutations: removing the epoch comparison and removing the viewer write guard each fail their test.

### Задача 6. Ограничение попыток входа

_Коммиты: `389aab9..7d85bd0`._

- limit = 10 failed credentials per 10 minutes per key (team: lower-cased name + first x-forwarded-for address, or admin + address; 'local' without header); blocked keys answer 429 with `Retry-After` BEFORE the password is checked (so a correct password does not help and an unknown team behaves the same as a known one); bad request shapes (400), 503 (admin not configured) and successful logins do not count, a success clears the key; records older than 1 hour are purged on every check; the check→verify→record order is not atomic, so a burst of N parallel wrong guesses can overshoot the limit by up to N−1 (accepted: bounded by connection concurrency; documented) — cost if wrong: a few extra guesses in a burst. Mutation: not clearing failures on success fails two tests.

### Задача 7. Игры, команды и пароли (API)

_Коммиты: `7d85bd0..2f87c88`._

- duplicate team names are 400 at game creation (case-insensitive, whole list rejected) but 409 when adding to an existing draft game (a conflict with existing state); team names are trimmed, 1–40 chars, no control characters; game name 1–80, totalDays 5–120 integer, 1–40 teams; createGameWithTeams is not one DB transaction (createGame/addBank own their transactions), so on any failure it deletes the half-built game (cascade) — tested with a name the DB rejects; seed is random per game (1…1 000 000); password = 6 chars from a 31-letter alphabet without look-alikes via randomBytes (31 does not divide 256, a tiny modulo bias — accepted for a classroom code, checked: not used for secrets elsewhere); dev-seed now imports generatePassword; admin route params are validated as UUID (non-UUID → 404, never reaches Postgres); inputs.ts now exports its small parsing helpers (Obj, isObj, bad, only, guard) for admin-inputs.ts. Mutations: password reset without session_epoch bump and removed rollback each fail their tests.

### Задача 8. Ход игры (API)

_Коммиты: `2f87c88..dc937dd`._

- close-day REQUIRES `expectedDay` (the day the teacher sees), so a double click or a second tab cannot close a second day (409 stale_day); advance closes at most 3 days per call (each its own transaction), always resumes from the database state, answers `done` when current ≥ target or all days are closed; target below the current day → 400 «Назад по времени перейти нельзя», above total+1 → 400; when the last day is closed the game is `paused` (phase-1 behaviour) until close-round; options/lesson-timer/advance/close-day parse strictly (unknown keys 400); new InputError (service.ts) maps to 400, RoundBalanceError's message now names the banks that do not balance («Проверьте банки: «Испорченная»»); assertGame turns a garbage or unknown game id into 404 before anything else. Test lesson: `act(route, id, body, cookie = admin)` silently replaced `undefined` with the admin cookie so the 401 test was vacuous — the "no cookie" case is now an explicit `null`. Mutations: advancing more than the batch size and ignoring expectedDay each fail tests.

### Задача 9. Таблица банков и «зайти в банк»

_Коммиты: `dc937dd..bd3a94b`._

- the plan's text contradicted itself (rule: red only for a gap within 7 days; example: the TZ scenario "red" although its gap is on day 21 while today is day 1) — the RULE wins, so the TZ scenario is yellow on day 1 and red from day 14 on (a unit test checks both, plus a table test of trafficOf); the table shows the FIRST day's shortfall of the nearest gap (80 млрд — the same number as the player's warning sentence), not the maximum; every figure comes from dashboard()/computeNorms()/EXP_FINES, so it equals the player's own screen (tested against /api/bank/overview); GET /api/admin/games/[gameId] loads banks one by one (25 teams < 8 s measured in a test); «зайти в банк» signs a viewer session with the bank's current session_epoch for 2 h and refuses banks of another game with 404; a password reset therefore also kills viewer sessions. Test lesson (again): a helper `f(…, cookie = admin)` swallowed an explicit `undefined` — "no cookie" is now `null`. Mutations: traffic ignoring gaps, and the view route ignoring game membership each fail tests.

### Задача 10. Настройки и профили заёмщиков (API)

_Коммиты: `bd3a94b..9efc1f0`._

- BorrowerPatch is the PARSED form (`{ rating?, demandLimit?: Decimal sums, maxRateBase?: Decimal fraction }`) produced by parseBorrowerPatch from display-unit strings (`demandLimitBn` 0–10 000 млрд, `maxRatePercent` 1–99 % — not 100, because an engine rate must be < 100 %); the max-rate field edits the borrower's BASE rate (the market shift from rate_hike events is added on top, as before); game.config stores `configDiff(defaultConfig, effective)` after every change; settings_log.changes = { author: 'admin', items:[{path,label,from,to}] } with day = the game's current day; borrower changes are logged with paths borrower.<id>.rating|demandLimit|maxRate; a request equal to the current values is a no-op without a log row; finished games refuse both kinds of edit (409), paused and draft games accept them; PATCH body must be exactly { changes: {path: "string"} } (1–120 pairs, values ≤ 40 chars, keys copied into a null-prototype object first so `__proto__` is just an unknown parameter); a 10 000-char value is stopped by the 10 KB body limit with 413 before parsing. The remaining demand shown to players is demand − what ALL banks already lent (0 when exceeded) — a borrower's demand lowered below existing exposure shows 0 left, existing loans are untouched. parseSettingValue (formerly private `parse`) is exported from engine/settings.ts and reused for borrower fields. Mutations: no log row, and no finished-game guard, each fail tests.

### Задача 11. События администратора (API)

_Коммиты: `9efc1f0..e2e65aa`._

- `parseEventInput(json, known)` — в `known` добавлено поле `day` (текущий день игры), потому что «expiresDay ≥ текущий день» без него проверить нельзя — безопасно: поле только расширяет тип — если неверно: проверка срока предложения была бы невозможна.
- дробные значения события (доля, шаг ставок, курс, сумма, ставка вкладчика) приходят строками в экранных единицах с запятой или точкой (как в настройках), целые (сила кризиса, срок, день) — числами; число вместо строки отвергается — единообразно с `PATCH settings` — если неверно: клиент должен слать число, правка в одном парсере.
- проверка состояния игры (черновик → «Игра ещё не начата…», завершена → «Игра завершена: события больше недоступны.») идёт ДО разбора тела, в `loadEventContext`; `triggerEvent` проверяет то же внутри транзакции (защита от гонки) — если неверно: в черновике неверный запрос получил бы 400 вместо 409.
- повторяющиеся банки в `bankIds` отвергаются (400), а не склеиваются молча; событие в игре на паузе разрешено (как в движке) — если неверно: преподаватель увидит отказ вместо тихой правки.

### Задача 12. Журнал операций (API)

_Коммиты: `e2e65aa..867dbe4`._

- поиск по описанию сводит регистр таблицей `translate(memo, ЗАГЛАВНЫЕ, строчные)` и строчной иглой из JS, а не `lower()`/`ilike` — тестовая база в локали C, где `lower` не понимает кириллицу, а на хостинге локаль неизвестна — если неверно: поиск работал бы по-разному в тесте и на боевой базе.
- группы: `player` = открытие обязательств и межбанковских заимствований/займов, кредиты, досрочное погашение, облигации, взносы; `loan_fee`, `open_emergency`, `loan_default`, `mass_withdrawal` — служебные (то есть следствия, а не решения игрока, как и в «Истории» игрока); неизвестный вид — служебный с названием «Служебная операция» — если неверно: в «Операциях игроков» появится или исчезнет лишняя строка.
- полнота названий проверяется сканированием `postEntry(... kind: '...')` в `src/engine` плюс `open_<вид>` для всех обязательств, а не списком вручную — новый вид проводки без названия ломает тест — если неверно: тест может пропустить вид, созданный динамически.
- фильтр принимает ровно параметры `bankId, group, fromDay, toDay, text, before, limit`; неизвестные и повторяющиеся параметры, дни вне 1–9999 и `fromDay > toDay` — 400; банк другой игры — 400 («Этот банк не участвует в игре…») — если неверно: клиент получил бы молча пустой или неверный список.
- `cash` = сумма строк по счёту CASH (null, если ноль), `amount` = сумма положительных строк проводки (дебет), оба строками с двумя знаками — как в плане — если неверно: подпись «деньги ±» в таблице журнала.

### Задача 13. Страницы: вход, список игр, создание игры

_Коммиты: `867dbe4..7ac3ab0`._

- проверка входа лежит в `src/app/admin/(panel)/layout.tsx` (группа маршрутов), а не в `src/app/admin/layout.tsx`: общий layout `/admin` оборачивал бы и `/admin/login`, и редирект на вход зациклился бы. Адреса не меняются. ВСЕ следующие страницы панели (T14–T17) создаются в `src/app/admin/(panel)/…`, например `(panel)/games/[gameId]/page.tsx` — если неверно: бесконечный редирект на странице входа.
- сверх плана добавлены `AdminLoginForm` (клиентская форма входа, гасит переход при 401) и `NewGameForm` (форма игры; `validateNewGame` повторяет серверные правила, чтобы ошибки были у поля) — выделены ради читаемости — если неверно: логика форм была бы в страницах.
- страница входа сразу пишет «Вход администратора не настроен…», если `ADMIN_PASSWORD` не задан/короче 8 знаков, а не только после неудачной попытки; ответ 503 при попытке показывает то же сообщение — если неверно: преподаватель гадал бы, почему пароль «не подходит».
- поле «число дней» — текстовое (`inputMode=numeric`), а не `type=number`: у числового поля нет управляемой ошибки по-русски и оно принимает «1e1» — если неверно: другая клавиатура на телефоне.
- пароли команд (6 знаков, алфавит без похожих символов — T7) остаются как есть; тест требует ≥6 знаков без пробелов — если неверно: слабые пароли, но они одноразовые на время занятия и защищены ограничением попыток.

### Задача 14. Панель игры: ход и таблица банков

_Коммиты: `7ac3ab0..68623d8`._

- страница игры лежит в `src/app/admin/(panel)/games/[gameId]/page.tsx` (по правилу из Task 13); сверх плана добавлены `ConfirmDialog`, `LessonPanel` (таймер и три переключателя), `AddTeamForm`, `Ranking`, `errors.ts` — выделены ради читаемости; ссылки «Настройки / События / Журнал» в шапку игры добавляют задачи 15–17 вместе со своими страницами (чтобы ни в одном коммите не было ссылки в никуда) — если неверно: в шапке панели пока нет навигации.
- подтверждение (родной <dialog>) — для «Начать игру», «Следующий день», «Перейти к дню», «Закрыть раунд», «Сменить пароль»; «Пауза/Продолжить» без окна — действие обратимо; «Отмена» стоит первой и получает фокус, клик по затемнению окно не закрывает — если неверно: лишнее нажатие у паузы или случайное закрытие окна.
- итоговый рейтинг строится из таблицы банков (по `totalProfit`, места только у банков с лицензией) и одинаков сразу после закрытия раунда и после обновления страницы; ответ `close-round` интерфейс не использует — если неверно: при равной прибыли порядок банков может отличаться от ответа API (сервер сортирует по id, интерфейс — по названию).
- «Вернуться в панель» сначала закрывает сессию просмотра (`POST /api/logout`), затем ведёт в панель: cookie «только чтение» не остаётся в браузере преподавателя — если неверно: просмотр останется действующим до истечения двух часов.
- ДЕФЕКТ ЭТАПА 2–3, найденный тестом смены пароля: `/` и `/bank/layout` проверяли только подпись cookie, поэтому после смены пароля устаревшая сессия бесконечно гоняла страницы `/` ↔ `/bank`. Исправлено общей `isSessionCurrent` (проверка номера сессии по базе) в `/`, `/bank/layout` и `withBank`; тест — «Сменить пароль…» (мутация возвращает цикл) — если неверно: игрок со сброшенным паролем видит бесконечную перезагрузку.
- `TopBar` пересчитывает «сейчас» при смене времени конца занятия (раньше показывал таймер, включённый позже, на минуту больше из-за 30-секундного тика); `.table-wrap` получил `position: relative`, иначе абсолютно позиционированные скрытые подписи `sr-only` выходили из рамки прокрутки и давали прокрутку всей страницы на телефоне — если неверно: мелкие расхождения таймера и боковая прокрутка у широких таблиц.
- переход к дню делает сервер порциями по три дня; интерфейс повторяет запрос, пока `done` не станет истиной, и при обрыве оставляет «Продолжить переход» (состояние берётся из базы, поэтому повтор безопасен) — если неверно: после обрыва связи преподавателю придётся ввести день заново.

### Задача 15. Страница настроек

_Коммиты: `68623d8..788efb3`._

- разделы настроек — вкладки (Ставки, Лимиты привлечения, Нормативы и штрафы, Кредиты и заёмщики, Регулятор, Пороги рисков) плюс вкладки «Заёмщики» и «Журнал изменений»; введённое хранится на странице и не теряется при переключении вкладок; после ошибки страница сама открывает вкладку с первой ошибкой — если неверно: сто полей одной простынёй или потеря введённого.
- «Вернуть к значению по умолчанию» сохраняет сразу (одно поле, запись в журнале), а не только подставляет значение в форму; «Сохранить изменения» неактивна, пока нет правок, рядом «Отменить правки» — если неверно: преподаватель ожидал бы, что кнопка лишь заполняет поле.
- в журнале запись выводится как «<подпись>: <было><единица> → <стало><единица>» по фактическим подписям каталога («РЕПО: ставка: 15% → 16,5%»), а не по примеру из плана («Ставка РЕПО …»); режимы показываются словами «разрешено/запрещено»; автор «admin» — «преподаватель» — если неверно: другой порядок слов в подписи.
- заёмщики сохраняются карточками по одному (свой запрос и своя запись в журнале на каждую правку; API задачи 10 принимает одного заёмщика), а не общей кнопкой «Сохранить изменения» — если неверно: два разных места сохранения на одной странице.
- клиент `api()` научен методу PATCH, а `ApiFailure` хранит тело ответа (`body`), чтобы страница раскладывала `errors[]` по полям; результат сохранения показывается только после перечитывания настроек, чтобы поля не мигали старым значением; в шапку игры добавлена навигация `GameNav` (Панель / Настройки), «События» и «Журнал» добавят задачи 16–17 — если неверно: другая навигация между разделами игры.
- тест итогового рейтинга панели (T14) был недетерминирован — автопроверки регулятора случайны и зависят от идентификаторов банков; в этой игре они отключены (setGameOptions), порядок определяет только штраф Гаммы — если неверно: редкое падение теста.

### Задача 16. Страница событий

_Коммиты: `788efb3..67d2b6a`._

- поля событий проверяются на странице теми же границами, что на сервере (ошибка стоит у нужного поля), а серверная проверка остаётся главной: её сообщение показывается в карточке события — если неверно: два места с одинаковыми правилами, при расхождении сработает серверное.
- банки по умолчанию не выбраны (массовое снятие, проверка) — преподаватель обязан выбрать сам; у «Досрочного погашения» по умолчанию выбраны все банки и тогда `bankIds` не отправляется; у «Крупного вкладчика» и заёмщиков пустой выбор с подсказкой — чтобы забытый выбор не стал молчаливым первым банком/заёмщиком — если неверно: лишний клик.
- подтверждение у событий для всех (кризис, ставки, курс, дефолт заёмщика) звучит «Это изменит всех игроков игры», у событий по выбранным банкам — «Это изменит всех выбранных игроков»; «Применить» повторно применяет событие ещё раз (событие — действие преподавателя, не идемпотентная операция; нажатие во время запроса блокируется) — если неверно: нет защиты от случайного повтора, кроме окна подтверждения.
- страница получает банки и день из `GET /api/admin/games/:id`, а заёмщиков и курс — из `GET …/settings`; отдельного API «контекст событий» не создаётся — если неверно: два запроса вместо одного.
- тест «досрочное погашение» подбирает заёмщика, у которого кредиты есть и у «Альфы», и у «Беты» (стартовые портфели банков различаются), а ошибку сервера проверяет подменой ответа POST — страница опрашивает статус игры раз в 5 с, и реальная смена статуса в базе дала бы гонку — если неверно: нестабильный тест.

### Задача 17. Страница журнала и проверки баланса

_Коммиты: `67d2b6a..d31bcc9`._

- ИЗМЕНЕНИЕ API ЗАДАЧИ 12, найденное при построении страницы: стартовые сделки банка (открывающие остатки, `deals.meta.opening`) больше не попадают в группу «Операции игроков», а относятся к «Служебным» — как и в «Истории» игрока, где их тоже нет; группы по-прежнему не пересекаются и покрывают весь журнал (тесты API это проверяют) — если неверно: преподаватель видел бы в «Операциях игроков» десятки записей, которых игроки не совершали.
- фильтры применяются кнопкой «Показать» (а не на лету), «Сбросить» возвращает всё; страница по 50 записей, «Показать ещё» идёт по курсору `before` и отбрасывает повторы; пока идёт загрузка новой выборки, прежние строки скрыты, а ответ на устаревший запрос отбрасывается — если неверно: мелькание старых строк или гонка ответов.
- проверка баланса вынесена в общий `BalanceResult` (его же использует панель игры): «Всё сходится…» либо по каждому проблемному банку — «не сходится на <сумма>» (если расхождение в активах/пассивах) или «не сходятся записи по сделкам и проводкам» (если расходятся сделки и проводки) — если неверно: прежний текст «не сходится на 0 сумов» при расхождении только по сделкам.
- общая лента «Изменения настроек и события» строится на странице из уже существующих API (журнал настроек из `GET …/settings` и события из `GET …/events`), сортировка по времени записи; отдельного серверного эндпоинта нет; в ленте — не больше 100 правок настроек и 300 событий (пределы этих API) — если неверно: в очень долгой игре старые записи ленты не видны.

### Задача 18. Доступность и язык страниц администратора

_Коммиты: `d31bcc9..a8b58de`._

- проверки из `polish.test.ts` вынесены в `tests/ui/audit.ts` (`pageAudit`, `auditPage(page, { allowAbbr? })`, `auditKeyboard(page)`); страницы игрока проходят через него без изменений (65 тестов); сцены администратора — 18 страниц и состояний (вход, список игр с ошибками формы и карточкой паролей, панель игры с красным банком, окном подтверждения, новым паролем, итоговым рейтингом, настройки с ошибкой/результатом/нормативами/заёмщиками/журналом, события с ошибкой и результатом, журнал с балансом/пустой выборкой/лентой) × светлая и тёмная тема × 1280 и 375 px + проверка Tab — если неверно: часть состояний страниц без проверки.
- первый прогон аудита страниц администратора прошёл без нарушений (страницы построены на уже проверенных токенах, подписях и компонентах); чтобы аудит не был пустым, в него по очереди внесены шесть нарушений (слабый контраст, переключатель без подписи, таблица без рамки прокрутки, невидимый фокус, второй h1, слово «undefined») — каждое ловится; окно подтверждения проверяется без клавиатурного обхода (в модальном окне Tab ходит только по его кнопкам) — если неверно: исправлений CSS в этой задаче нет.

### Задача 19. Сквозной сценарий преподавателя и скриншоты

_Коммиты: `a8b58de..3b4bbc2`._

- сценарий идёт со стандартными стартовыми банками (без особой раскладки, как в этапе 2): «Альфа» привлекает 100 млрд на 21 день и выдаёт 100 млрд на 26 дней — этого достаточно для кассового разрыва в районе 21-го дня (проверено отдельным исследованием: разрыв около 37 млрд); день разрыва и сумма у стандартных банков немного меняются от запуска к запуску, поэтому тест не требует «ровно 21-го» и закрывает разрывы по очереди самым дешёвым из вариантов, выбираемых кнопкой на странице (межбанковский кредит оформляется на странице рынка) — если неверно: нестабильный тест.
- у «Беты», которая весь месяц ничего не делает, к 30-му дню отзывается лицензия или возникают аварийные кредиты — так задумана игра для пассивной команды; поэтому итоговый рейтинг сверяется с рейтингом игрока (те же места, имена и прибыль, банк без лицензии — «—» и «вне зачёта») и с прибылью по проводкам до копейки, а не с «местами 1 и 2» — если неверно: тест ждал бы мест, которых у пассивной команды нет.
- осмотр скриншотов нашёл дефекты, которых не видели проверки доступности (они проверяют наличие имён, контраст и прокрутку, но не удобство): название банка рвалось по буквам, плашка «Лицензия отозвана» вытягивалась столбиком, кнопки «Зайти в банк / Сменить пароль» уезжали за край рамки таблицы, поля таймера, «Перейти к дню» и «Добавить команду» на телефоне сжимались до нескольких пикселей. Исправлено: действия — в первой колонке под названием (на широком экране она закреплена при прокрутке), денежные ячейки не переносятся, у полей ввода минимальная ширина и перенос кнопок; регрессионный тест «читаемость на экране 375/1280 px» — если неверно: на таблице банков остаётся прокрутка вбок для правых колонок (это штатная прокрутка внутри рамки).
- скриншоты страниц администратора (20 файлов, 6 МБ) лежат в `docs/screenshots/admin-*.png` и обновляются только `npm run screenshots` (`BANKER_SCREENSHOTS=1`); обычные прогоны файлов не трогают — если неверно: репозиторий тяжелее на 6 МБ.

## Итоговая самопроверка (Review Focus)

Подагентов в этой сессии нет (по условиям работы), поэтому итоговый просмотр всей ветки сделан самим исполнителем после последней задачи; автор своего кода слепые пятна не видит, и это ослабляет проверку по сравнению с независимым ревьюером — решение о слиянии остаётся за владельцем проекта. Что проверено сверх тестов задач: каждый маршрут `src/app/api` — под `withAdmin` или `withBank` (без охраны только вход и выход, это проверено скриптом по всем файлам); все записывающие маршруты игрока — с `{ write: true }` (исключение — `preview`, он ничего не меняет, и «режиму просмотра» он нужен намеренно); cookie `HttpOnly`, `SameSite=Lax`, `Secure` на https; секрет сессии ≥ 24 знаков, иначе сервер не стартует; тело запроса ≤ 10 КБ; запросы к базе везде с параметрами, динамические части журнала собраны фрагментами библиотеки `postgres` (параметры, а не склейка строк); в разметке нет `dangerouslySetInnerHTML`, кроме скрипта темы.

| Строка Review Focus | Чем доказано |
|---|---|
| 1. Чужой в админке | `tests/api/admin-login.test.ts`, `tests/admin-auth.test.ts` (подделанная, просроченная, чужого вида cookie; игрок и администратор — разные токены), «все маршруты требуют входа администратора» в `tests/api/admin-flow.test.ts`, 503 без `ADMIN_PASSWORD` на странице входа (`tests/ui/admin-games.test.ts`), запись в банк из «режима просмотра» запрещена (`tests/admin-auth.test.ts`, `tests/api/admin-login.test.ts`, `tests/ui/admin-panel.test.ts`: «Подтвердить» даёт «операции недоступны», сделок нет). Мутации: убрана проверка входа в layout — падает; обработчик 401 — падает. |
| 2. Подбор и утечка паролей | `tests/api/throttle.test.ts` (429 «подождите N мин», верный пароль после блокировки не помогает, 20 параллельных попыток), `tests/api/admin-games.test.ts` (пароль возвращается один раз, в базе только хэш), смена пароля выбрасывает старый вход, старую сессию и сессии просмотра (`tests/ui/admin-panel.test.ts`; найден и исправлен настоящий дефект — зацикленные переходы со старой сессией). Мутация: не очищать неудачи после входа — падает. |
| 3. Вредные настройки | `tests/settings.test.ts`, `tests/api/admin-settings.test.ts` (неизвестные и служебные имена, `__proto__`, отрицательные, экспонента, 100 %, min > max, массивы, 10 КБ → 413; всё или ничего — конфиг и журнал не меняются), интерфейс: ошибка под полем и сохранение введённого (`tests/ui/admin-settings.test.ts`). Мутации: нет записи в журнал, нет запрета для завершённой игры, ошибки не под полями, отправка всех полей — падают. |
| 4. Двойное нажатие и два преподавателя | `tests/api/admin-flow.test.ts` (два одновременных закрытия одного дня — один успех и 409; «Перейти к дню» порциями и продолжение), `tests/ui/admin-panel.test.ts` (двойной щелчок, две вкладки — «День уже закрыт»), `tests/api/admin-events.test.ts` и UI (событие в черновике и на завершённой игре — 409). Мутации: убрана защита от повторов — падает. |
| 5. Пустые и крайние состояния | игра без команд, без событий, с пустым журналом («Записей нет»), 25 команд на 375 px, завершённая игра, окна подтверждения, ошибки форм — в `tests/ui/admin-*.test.ts`; `tests/ui/admin-polish.test.ts` — 18 состояний страниц × светлая/тёмная × 1280/375 px + Tab; аудит проверен внесением шести нарушений (все пойманы). |

Сквозной сценарий занятия (`tests/ui/admin-journey.test.ts`: преподаватель и две команды, 11 шагов) прошёл 20 прогонов подряд без сбоя; один сбой при пересъёмке скриншотов не воспроизвёлся — тест после него сделан устойчивее (день первого разрыва не жёстко «21-й»).

## Найдено и исправлено сверх плана

- Устаревшая сессия после смены пароля зацикливала страницы `/` ↔ `/bank` (задача 14, тест смены пароля).
- Таймер занятия в шапке игрока показывал на минуту больше, пока не пройдёт 30-секундный тик (задача 14).
- Скрытые подписи `sr-only` внутри таблицы выходили из рамки прокрутки и давали прокрутку всей страницы на телефоне (задача 14).
- Стартовые сделки банка попадали в «Операции игроков» журнала (задача 17, меняет API задачи 12).
- По скриншотам (задача 19): название банка рвалось по буквам, плашка «Лицензия отозвана» вытягивалась столбиком, кнопки действий уезжали за край таблицы, поля таймера/«Перейти к дню»/«Добавить команду» на телефоне схлопывались.
- Недетерминированный тест итогового рейтинга панели (задача 15) и нестабильный тест рынка этапа 2 (задача 1).

## Отложенные мелочи (на усмотрение владельца)

- Ограничение попыток входа: порядок «проверить → сверить пароль → записать» не атомарен, пачка параллельных неверных попыток превысит предел на число соединений; ключ строится по `x-forwarded-for`, который за собственным прокси нужно перезаписывать (на Vercel это делает платформа).
- Алфавит паролей команд (31 знак) не делит 256 нацело — крошечное смещение; для одноразового учебного кода принято.
- «Режим просмотра банка» может вызывать `preview` (расчёт без записи) — намеренно; рейтинг виден игрокам, пока преподаватель его не скрыл.
- Максимальная ставка заёмщика в панели меняет его базовую ставку; сдвиг рынка от событий «ставки» добавляется сверху, как и раньше.
- Лента «Изменения настроек и события» показывает не больше 100 правок настроек и 300 событий.
- Страница игры загружает банки по одному (25 команд — быстрее 8 с, измерено тестом); для сотен команд понадобится выборка одним запросом.
- Таблица банков на экранах уже ~1100 px прокручивается вбок внутри своей рамки (колонка с названием и кнопками закреплена).
- Поиск в журнале сводит регистр для русских и латинских букв; другие алфавиты ищутся с учётом регистра.
- Несколько раундов в одной игре не поддержаны (раунд = игра), демо-игра и инструкция развёртывания — этап 4.

