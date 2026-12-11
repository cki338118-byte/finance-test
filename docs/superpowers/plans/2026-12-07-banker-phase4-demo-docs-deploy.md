# Этап 4 «Демо-игра, документация, развёртывание» — план реализации

> **Для исполнителя:** REQUIRED SUB-SKILL: superpowers:executing-plans (план выполняется самим исполнителем, по задачам, с тестами сначала). Шаги — флажки `- [ ]`.

**Цель:** добавить кнопку «Создать демо-игру» (пять банков с разными стратегиями сыграли 11 дней сами, через те же функции движка, что и интерфейс), страницу проверки работоспособности, документацию (руководство преподавателя, развёртывание, устройство проекта) и выложить сайт на Supabase + Vercel.

**Архитектура:** `src/server/demo.ts` — сценарий демо-игры как данные (функции действий по дням и стилям) и исполнитель, который вызывает `commitOp`, `placeOrder`, `takeOrder`, `triggerEvent`, `closeDay`; `POST /api/admin/demo`; кнопка на `/admin`. `GET /api/health` отвечает только флагами «да/нет». Развёртывание — последняя задача: ключи Vercel и Supabase запрашиваются через защищённую форму (в репозиторий и в чат не попадают).

**Стек:** тот же (Next.js 16, TypeScript, postgres.js, Vitest, Playwright).

**Спек:** `docs/superpowers/specs/2026-12-06-banker-simulator-design.md` (§18 демо-игра, §19 документация, §20 порядок работы). Этапы 1–3 готовы: `banker/`, 1115 тестов, гейт — `banker/scripts/check-all.sh`.

## Общие ограничения

- Деньги — только `Decimal`; в `src/engine` запрещены не помеченные `Number(`, `parseFloat`, `Math.round` (сценарий лежит в `src/server`, но суммы всё равно через `BN`/`D`).
- Весь текст для людей — по-русски, простыми словами; английские сокращения только в скобках после русского названия.
- **Секреты:** ни ключи Vercel/Supabase, ни пароль базы, ни `ADMIN_PASSWORD`, ни `SESSION_SECRET` не попадают в файлы репозитория, коммиты, логи тестов и ответы API. Ключи запрашиваются только формой `request_credential`.
- Пароль администратора на боевом сайте — не короче 8 знаков, `SESSION_SECRET` — не короче 24.
- Ветка `claude/banker-simulator-website-c0zfir`; PR — только по просьбе; подагентов не использовать.

## Review Focus

1. **Сценарий демо рассинхронизировался с правилами:** действие отклонено движком (лимит, спрос, ставка выше рыночной), игра остановилась не на 12-м дне, баланс не сходится — тест требует «ни одного отклонённого действия сценария», день 12, «Всё сходится» и одинаковый итог у двух запусков (в сценарии нет скрытой случайности) — Task 1.
2. **Утечка секретов:** `/api/health` и `scripts/check-deploy.ts` не выводят значений переменных и паролей; `.env*` в `.gitignore`; поиск по репозиторию не находит строк подключения и ключей — Tasks 3, 5.
3. **Долгий запрос:** создание демо-игры не дольше 30 с на обычной машине (лимит функции Vercel — 300 с); ошибка посередине не оставляет «полуигры» — Tasks 1, 2.
4. **Развёртывание на pooler Supabase:** `prepare: false`, схема применяется повторно без ошибок, переменные заданы, `/api/health` показывает «всё в порядке» на живом адресе — Tasks 3, 5.
5. **Документы не врут:** все ссылки и картинки в `README.md` и `docs/*.md` существуют, все переменные из `.env.example` описаны в инструкции — Task 4.

---

## Структура файлов

```
banker/
  src/server/demo.ts                      Task 1: DEMO_TEAMS, createDemoGame, сценарий
  src/app/api/admin/demo/route.ts         Task 2: POST — создать демо-игру
  src/app/admin/(panel)/page.tsx          Task 2: кнопка «Создать демо-игру»
  src/app/api/health/route.ts             Task 3: GET — флаги работоспособности
  scripts/check-deploy.ts                 Task 3: проверка живого адреса
  scripts/db-init.ts                      Task 3: применить схему к DATABASE_URL
  tests/db/demo.test.ts, tests/api/admin-demo.test.ts, tests/ui/admin-demo.test.ts
  tests/api/health.test.ts, tests/ui/deploy-check.test.ts, tests/docs.test.ts
docs/teacher-guide.md, docs/deploy.md, docs/architecture.md   Task 4
```

---

### Task 1: Сценарий демо-игры (сервер)

**Files:** Create: `banker/src/server/demo.ts`; Test: `banker/tests/db/demo.test.ts`

**Interfaces:** Produces: `DEMO_TEAMS: { key: 'careful'|'lender'|'interbank'|'risky'|'balanced'; name: string; style: string }[]` (названия «Осторожный», «Кредитный», «Межбанковский», «Рисковый», «Сбалансированный» и описание стратегии одной фразой); `createDemoGame(sql: Sql, o?: { name?: string; stopDay?: number }): Promise<{ gameId: string; stoppedAtDay: number; teams: { bankId: string; name: string; style: string; password: string }[]; skipped: string[] }>` — создаёт игру на 30 дней с пятью банками, запускает её, проигрывает сценарий по дням 1…`stopDay − 1` (по умолчанию 12 → закрыто 11 дней) и оставляет игру идущей на дне `stopDay`; `skipped` — описания действий сценария, которые движок отклонил (в норме пусто). Параметры игры демо: `autoInspection: false` (штрафы — только по событию сценария, итог не зависит от случайности).

- [ ] **Step 1: Падающие тесты** (БД): пять банков с названиями из `DEMO_TEAMS` и разными паролями; `current_day = 12`, статус `running`; `skipped` пуст; `verifyRoundBalance(...).ok`; стратегии видны в данных: «Осторожный» — без нарушений нормативов и без аварийных кредитов; «Кредитный» — больше всех кредитов и есть кредиты заёмщикам C/D; «Межбанковский» — есть сделка `interbank_borrow` (занял на рынке) и принятое предложение крупного вкладчика; «Рисковый» — нарушения нормативов и штрафы больше нуля; «Сбалансированный» — есть и депозиты, и кредиты, и облигации; в `events` — повышение ставок, крупный вкладчик, массовое снятие, изменение курса и проверка регулятора; у каждого банка есть новости; повторный запуск даёт тот же чистый итог (прибыль каждого банка совпадает до копейки с первым запуском) — доказательство отсутствия скрытой случайности; `stopDay` 5 и 12 работают, а `stopDay` вне 2…30 — отказ; время создания < 30 с; при ошибке посередине (подмена: `stopDay` не проходит проверку до создания игры) в базе нет новой игры.
- [ ] **Step 2–4:** Run → FAIL → реализовать (сценарий — данные: функции `(ctx) => OperationInput | null` по дням для каждого стиля; ставки кредитов — от `maxBorrowerRate`, чтобы сценарий не рассинхронизировался с настройками; исполнитель — через `commitOp`/`placeOrder`/`takeOrder`/`triggerEvent`/`closeDay`; принять предложение крупного вкладчика — через `accept_offer`) → PASS; мутации: убрать действие «Рискового» — тест на нарушения падает; `scripts/check-all.sh`. **Commit** `feat(banker): demo game scenario`.

### Task 2: Кнопка «Создать демо-игру»

**Files:** Create: `banker/src/app/api/admin/demo/route.ts`; Modify: `banker/src/app/admin/(panel)/page.tsx`, `banker/src/lib/admin-types.ts` (`CreatedDemoResponse`); Test: `banker/tests/api/admin-demo.test.ts`, `banker/tests/ui/admin-demo.test.ts`

**Interfaces:** Consumes: `createDemoGame` (Task 1), `withAdmin`. Produces: `POST /api/admin/demo` с телом `{}` → 201 `CreatedDemoResponse = { gameId, stoppedAtDay, teams: { bankId, name, style, password }[] }`; `export const maxDuration = 120`. Кнопка на `/admin`: «Создать демо-игру» с пояснением («Пять банков с разными стратегиями сыграют 11 дней сами. Игру можно продолжить с панели или войти в любой банк»), на время создания — «Создаём демо-игру… это займёт несколько секунд» и блокировка повторного нажатия; результат — карточка паролей и описание стилей, ссылка «Открыть игру».

- [ ] **Step 1: Падающие тесты:** API — без входа 401; лишние поля тела → 400; успех → 201 с пятью командами и паролями, игра в списке `GET /api/admin/games` на дне 12; пароль демо-команды входит на странице игрока; два нажатия подряд — две игры (демо не идемпотентно); ошибка движка → понятное сообщение, игра не остаётся. UI — кнопка создаёт игру, показывает карточку паролей (пять строк), стили команд и ссылку; двойной щелчок создаёт одну игру; панель созданной игры показывает пять банков и день 12; 375 px без прокрутки вбок; добавить сцену в `tests/ui/admin-polish.test.ts` («список игр: демо-игра»).
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): admin demo game button`.

### Task 3: Проверка работоспособности и инструменты развёртывания

**Files:** Create: `banker/src/app/api/health/route.ts`, `banker/scripts/check-deploy.ts`, `banker/scripts/db-init.ts`; Modify: `banker/package.json` (скрипты `db:init`, `check:deploy`), `banker/.env.example`; Test: `banker/tests/api/health.test.ts`, `banker/tests/ui/deploy-check.test.ts`

**Interfaces:** Produces: `GET /api/health` (без входа) → `{ ok: boolean, checks: { database: boolean, schema: boolean, sessionSecret: boolean, adminPassword: boolean } }`, 200 если всё `true`, иначе 503; значений переменных и текстов ошибок базы в ответе нет. `checkDeployment(baseUrl: string, o?: { adminPassword?: string }): Promise<{ ok: boolean; lines: { ok: boolean; text: string }[] }>` — проверяет `/api/health`, страницу входа, страницу `/admin/login` и (если дан пароль) вход администратора; CLI: `npm run check:deploy -- https://адрес` (пароль — из переменной `CHECK_ADMIN_PASSWORD`, не из аргументов). `npm run db:init` применяет `db/schema.sql` к `DATABASE_URL` (безопасно повторяется) и не печатает строку подключения.

- [ ] **Step 1: Падающие тесты:** health при полном окружении — 200 и все флаги `true`; без `ADMIN_PASSWORD` или с коротким — `adminPassword: false` и 503; без `SESSION_SECRET` / с коротким — `sessionSecret: false`; база недоступна (неверный адрес) — `database: false`, `schema: false`, текст ошибки не раскрывается; в теле нет ни одной подстроки из значений переменных (пароль, секрет, строка подключения); `checkDeployment` на поднятом приложении — все строки `ok`, а на несуществующем адресе — понятная строка об ошибке; `db:init` дважды подряд без ошибок на пустой базе.
- [ ] **Step 2–4:** Run → FAIL → реализовать → PASS; `scripts/check-all.sh`. **Commit** `feat(banker): health endpoint and deploy tooling`.

### Task 4: Документация

**Files:** Create: `docs/teacher-guide.md` (руководство преподавателя, по шагам занятия, со ссылками на скриншоты `docs/screenshots/admin-*.png`, демо-игра, что делать при сбоях), `docs/deploy.md` (развёртывание: Supabase — проект, схема, строка подключения pooler; Vercel — репозиторий, Root Directory `banker`, переменные `DATABASE_URL`, `SESSION_SECRET`, `ADMIN_PASSWORD`; проверка `npm run check:deploy`; смена пароля; обновление; типичные ошибки), `docs/architecture.md` (устройство проекта для разработчика: слои, где что лежит, правила денег, как запускать тесты, как менять настройки по умолчанию и добавлять событие); Modify: `banker/README.md` (статус «этапы 1–4», ссылки на документы, демо-игра), `banker/.env.example`; Test: `banker/tests/docs.test.ts`

- [ ] **Step 1: Падающий тест** `tests/docs.test.ts`: каждая относительная ссылка и картинка в `README.md` и `docs/*.md` указывает на существующий файл; каждая переменная из `.env.example` описана в `docs/deploy.md`; в документах нет «TODO», «TBD», «<заполнить>»; в репозитории нет файлов `.env` (кроме `.env.example`) и строк вида `postgres://…:пароль@` с настоящим паролем (поиск по шаблону в отслеживаемых файлах).
- [ ] **Step 2–4:** Run → FAIL → написать документы → PASS; `scripts/check-all.sh`. **Commit** `docs(banker): teacher guide, deployment and architecture`.

### Task 5: Развёртывание на Supabase и Vercel (требует ключей владельца)

**Files:** Modify: `docs/deploy.md` (уточнения по результатам реального развёртывания, без секретов и без личных адресов)

**Interfaces:** Consumes: ключи через `request_credential` (Supabase Management API — `api.supabase.com`, Vercel — `api.vercel.com`); `npm run db:init`, `npm run check:deploy`.

- [ ] **Step 1:** запросить ключи формой (по одному хосту), не сохраняя значений нигде, кроме защищённого хранилища среды.
- [ ] **Step 2:** Supabase: создать проект (пароль базы — случайный, показывается владельцу один раз вне репозитория), применить схему (через SQL-интерфейс Management API или `db:init`), получить строку подключения pooler (порт 6543).
- [ ] **Step 3:** Vercel: создать проект из репозитория (Root Directory `banker`), задать `DATABASE_URL`, `SESSION_SECRET` (случайный, ≥ 32 знака), `ADMIN_PASSWORD` (случайный, ≥ 12 знаков, показывается владельцу один раз), развернуть ветку.
- [ ] **Step 4:** `npm run check:deploy -- <адрес>`: все строки `ok`; вручную в браузере (Playwright) — вход администратора, «Создать демо-игру», вход под демо-командой; результат и сделанное записать в журнал решений (без секретов). **Commit** `docs(banker): deployment notes`.

### Task 6: Завершение этапа 4

- [ ] **Step 1:** `npm run typecheck`, `npm run build`, `TEST_DATABASE_URL=… scripts/check-all.sh` — всё зелёное; самопроверка по Review Focus (каждая строка — тест, который её доказывает); поиск по репозиторию на секреты.
- [ ] **Step 2:** `README.md`: статус «этапы 1–4 готовы», вычеркнуть выполненное из «Пока не реализовано», журнал решений `docs/superpowers/plans/2026-12-07-banker-phase4-demo-docs-deploy.rulings.md`. **Commit** `docs(banker): phase 4 readme and rulings`; **Push**. Завершить навыком finishing-a-development-branch (PR — только по просьбе).
