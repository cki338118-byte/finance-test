-- «Банкир»: схема базы данных (Supabase / PostgreSQL 15+).
-- Файл идемпотентен: его можно запускать повторно (Supabase → SQL Editor → вставить → Run).
-- Все таблицы лежат в отдельной схеме banker. На них включена защита RLS без политик, поэтому публичный ключ
-- Supabase (anon) ничего не видит: к данным ходит только сервер приложения по строке подключения DATABASE_URL.

create schema if not exists banker;

-- ---------------------------------------------------------------- игры и банки
create table if not exists banker.games (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  status        text not null default 'draft' check (status in ('draft', 'running', 'paused', 'finished')),
  current_day   int  not null default 1,
  total_days    int  not null default 30,
  seed          int  not null default 1,
  config        jsonb not null default '{}'::jsonb,  -- только изменения относительно настроек по умолчанию
  market        jsonb not null default '{"baseShift":"0","crisis":false,"depositCapacityFactor":"1"}'::jsonb,
  fx_rate       numeric(18,4) not null default 12000,
  lesson_end    timestamptz,                          -- «конец занятия» для обратного отсчёта (только показ)
  created_at    timestamptz not null default now()
);

alter table banker.games add column if not exists options jsonb not null default '{}'::jsonb;  -- параметры игры (случайные дефолты, автопроверки, рейтинг)

create table if not exists banker.banks (
  id                uuid primary key default gen_random_uuid(),
  game_id           uuid not null references banker.games(id) on delete cascade,
  name              text not null,
  password_hash     text not null,
  status            text not null default 'active' check (status in ('active', 'revoked')),
  revoked_day       int,
  emergency_streak  int not null default 0,
  low_car_streak    int not null default 0,
  last_closed_day   int not null default 0,
  capital_injected  numeric(24,2) not null default 0,
  variant           int not null default 0,
  created_at        timestamptz not null default now(),
  unique (game_id, name)
);

alter table banker.banks add column if not exists session_epoch int not null default 0;  -- растёт при смене пароля: старые входы команды перестают действовать
-- номер состояния банка: каждая запись (saveBank) берёт новый номер из последовательности — сервер по нему понимает,
-- что сохранённое в памяти состояние устарело. Номера не повторяются даже после отката; 0 — «неизвестно», не кэшируется.
-- бот-банк: управляется правилами сервера, входа в него нет
alter table banker.banks add column if not exists is_bot boolean not null default false;
alter table banker.banks add column if not exists bot_style text;
alter table banker.banks add column if not exists low_capital_streak int not null default 0;  -- дней подряд капитал ниже минимального
create sequence if not exists banker.bank_version_seq;
alter table banker.banks add column if not exists version bigint not null default 0;

create table if not exists banker.borrowers (
  game_id        uuid not null references banker.games(id) on delete cascade,
  id             text not null,
  name           text not null,
  sector         text not null,
  rating         text not null check (rating in ('A', 'B', 'C', 'D')),
  demand_limit   numeric(24,2) not null,
  collaterals    jsonb not null,
  loan_types     jsonb not null,
  max_rate_base  numeric(12,8) not null,
  primary key (game_id, id)
);

-- ---------------------------------------------------------------- книга проводок
create table if not exists banker.entries (
  id          uuid primary key default gen_random_uuid(),
  seq         bigint generated always as identity,
  bank_id     uuid not null references banker.banks(id) on delete cascade,
  day         int  not null,
  kind        text not null,
  memo        text not null default '',
  deal_id     uuid,
  created_at  timestamptz not null default now()
);
create index if not exists entries_bank_day on banker.entries (bank_id, day);
create index if not exists entries_bank_seq on banker.entries (bank_id, seq);  -- догрузка новых проводок банка по номеру

create table if not exists banker.entry_lines (
  entry_id  uuid not null references banker.entries(id) on delete cascade,
  line_no   int  not null,
  account   text not null,
  amount    numeric(24,2) not null,           -- дебет «+», кредит «−»
  primary key (entry_id, line_no)
);

-- Сумма строк каждой проводки обязана быть нулём: проверяется при фиксации транзакции.
create or replace function banker.check_entry_balanced() returns trigger language plpgsql as $$
declare total numeric;
begin
  select coalesce(sum(amount), 0) into total from banker.entry_lines where entry_id = new.entry_id;
  if total <> 0 then
    raise exception 'Проводка % не сбалансирована: сумма строк %', new.entry_id, total using errcode = '23514';
  end if;
  return null;
end $$;

drop trigger if exists entry_lines_balanced on banker.entry_lines;
create constraint trigger entry_lines_balanced
  after insert or update on banker.entry_lines
  deferrable initially deferred
  for each row execute function banker.check_entry_balanced();

-- ---------------------------------------------------------------- сделки и платежи
create table if not exists banker.deals (
  id               uuid primary key default gen_random_uuid(),
  bank_id          uuid not null references banker.banks(id) on delete cascade,
  kind             text not null,
  side             text not null check (side in ('asset', 'liability')),
  counterparty_id  text,
  principal        numeric(24,2) not null,
  fx_usd           numeric(24,2),
  rate             numeric(12,8) not null,
  start_day        int not null,
  maturity_day     int,
  interest_mode    text not null check (interest_mode in ('interest_day', 'at_maturity')),
  accrued          numeric(24,2) not null default 0,
  paid             numeric(24,2) not null default 0,
  accrual_through  int not null default 0,
  status           text not null default 'active' check (status in ('active', 'repaid', 'defaulted')),
  carrying         numeric(24,2) not null,
  meta             jsonb not null default '{}'::jsonb
);
create index if not exists deals_bank_status on banker.deals (bank_id, status);

create table if not exists banker.cash_flows (
  id         uuid primary key default gen_random_uuid(),
  bank_id    uuid not null references banker.banks(id) on delete cascade,
  deal_id    uuid references banker.deals(id) on delete cascade,
  due_day    int  not null,
  kind       text not null check (kind in ('principal', 'interest', 'opex')),
  direction  text not null check (direction in ('in', 'out')),
  amount     numeric(24,2) not null,
  status     text not null default 'scheduled' check (status in ('scheduled', 'paid', 'cancelled')),
  memo       text not null default '',
  paid_day   int
);
create index if not exists cash_flows_due on banker.cash_flows (bank_id, status, due_day);

-- ---------------------------------------------------------------- операции игроков и защита от повторов
create table if not exists banker.operations (
  id               uuid primary key default gen_random_uuid(),
  bank_id          uuid not null references banker.banks(id) on delete cascade,
  idempotency_key  text not null,
  type             text not null,
  input            jsonb not null,
  result           jsonb not null,
  day              int not null,
  created_at       timestamptz not null default now(),
  unique (bank_id, idempotency_key)
);

-- ---------------------------------------------------------------- межбанковский рынок и предложения
create table if not exists banker.market_orders (
  id           uuid primary key default gen_random_uuid(),
  game_id      uuid not null references banker.games(id) on delete cascade,
  bank_id      uuid not null references banker.banks(id) on delete cascade,
  side         text not null check (side in ('offer', 'request')),
  amount       numeric(24,2) not null,
  remaining    numeric(24,2) not null,
  rate         numeric(12,8) not null,
  term_days    int not null,
  status       text not null default 'open' check (status in ('open', 'filled', 'cancelled')),
  created_day  int not null,
  created_at   timestamptz not null default now()
);
create index if not exists market_orders_game on banker.market_orders (game_id, status);

create table if not exists banker.offers (
  id           uuid primary key default gen_random_uuid(),
  bank_id      uuid not null references banker.banks(id) on delete cascade,
  kind         text not null,
  amount       numeric(24,2) not null,
  term_days    int not null,
  rate         numeric(12,8) not null,
  expires_day  int not null,
  status       text not null default 'open' check (status in ('open', 'accepted', 'declined', 'expired'))
);

-- ---------------------------------------------------------------- регулятор, события, новости
create table if not exists banker.violations (
  id           uuid primary key default gen_random_uuid(),
  bank_id      uuid not null references banker.banks(id) on delete cascade,
  day          int not null,
  norm         text not null,
  value        numeric(24,8),
  limit_value  numeric(24,8) not null,
  shortfall    numeric(24,2) not null,
  fine         numeric(24,2) not null,
  reason       text not null
);
create index if not exists violations_bank on banker.violations (bank_id, day);

create table if not exists banker.day_closings (
  game_id    uuid not null references banker.games(id) on delete cascade,
  day        int not null,
  closed_at  timestamptz not null default now(),
  primary key (game_id, day)
);

create table if not exists banker.day_snapshots (
  bank_id  uuid not null references banker.banks(id) on delete cascade,
  day      int not null,
  data     jsonb not null,
  primary key (bank_id, day)
);

create table if not exists banker.news (
  id          bigint generated always as identity primary key,
  game_id     uuid not null references banker.games(id) on delete cascade,
  bank_id     uuid references banker.banks(id) on delete cascade,   -- null — новость для всех
  day         int not null,
  kind        text not null,
  text        text not null,
  created_at  timestamptz not null default now()
);
create index if not exists news_game on banker.news (game_id, id);

create table if not exists banker.events (
  id          uuid primary key default gen_random_uuid(),
  game_id     uuid not null references banker.games(id) on delete cascade,
  day         int not null,
  type        text not null,
  params      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create table if not exists banker.settings_log (
  id          bigint generated always as identity primary key,
  game_id     uuid not null references banker.games(id) on delete cascade,
  day         int not null,
  changes     jsonb not null,
  created_at  timestamptz not null default now()
);

-- неудачные попытки входа (ограничение подбора паролей): 10 за 10 минут на ключ
create table if not exists banker.login_attempts (
  key  text not null,
  at   timestamptz not null default now()
);
create index if not exists login_attempts_key_at on banker.login_attempts (key, at);

-- ---------------------------------------------------------------- защита: RLS без политик на всех таблицах схемы
do $$
declare r record;
begin
  for r in select tablename from pg_tables where schemaname = 'banker' loop
    execute format('alter table banker.%I enable row level security', r.tablename);
  end loop;
  -- публичные роли Supabase не должны даже видеть схему (если такие роли есть)
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on schema banker from anon';
    execute 'revoke all on all tables in schema banker from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on schema banker from authenticated';
    execute 'revoke all on all tables in schema banker from authenticated';
  end if;
end $$;

-- ---------------------------------------------------------------- номер версии банка при любой записи
-- Любая вставка или правка сделок, платежей, нарушений и предложений (кем бы она ни делалась — сервером или вручную)
-- даёт банку новый номер версии: сохранённое в памяти сервера состояние такого банка перестаёт считаться актуальным.
-- Триггер на запрос, а не на строку: закрытие дня правит сотни строк одним запросом — номер меняется один раз.
create or replace function banker.bump_bank_version() returns trigger language plpgsql as $$
begin
  update banker.banks b set version = nextval('banker.bank_version_seq') where b.id in (select distinct c.bank_id from changed c);
  return null;
end $$;
do $$
declare t text;
begin
  foreach t in array array['deals', 'cash_flows', 'violations', 'offers'] loop
    execute format('create or replace trigger %I after insert on banker.%I referencing new table as changed for each statement execute function banker.bump_bank_version()', t || '_version_ins', t);
    execute format('create or replace trigger %I after update on banker.%I referencing new table as changed for each statement execute function banker.bump_bank_version()', t || '_version_upd', t);
  end loop;
end $$;
-- банкам, у которых номера ещё нет (созданы до появления номера), — номер сразу: дальше его меняют сохранение и триггеры
update banker.banks set version = nextval('banker.bank_version_seq') where version = 0;
