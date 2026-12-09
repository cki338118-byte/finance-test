import { randomBytes, randomInt } from 'node:crypto';
import type { AdminEventRow, AdminGameRow, JournalFilter, JournalPage, SettingsLogRow, SettingsPage } from '../lib/admin-types';
import { defaultConfig } from '../engine/config';
import { applySettings, configDiff, describeSettings, type AppliedChange, type SettingError } from '../engine/settings';
import { D } from '../engine/money';
import type { BorrowerPatch, EventKnown } from './admin-inputs';
import { describeEvent, kindLabel, kindsOfGroup } from './admin-views';
import { loadGame } from './persistence';
import { hashPasswordAsync } from './auth';
import type { Sql } from './db';
import { defaultOptions, mergeOptions, type GameOptions } from '../engine/gameOptions';
import { BOT_STYLES, isBotStyle, playBots, type BotStyle } from './bot';
import { GameStateError, InputError, NotFoundError, addBank, closeDay, createGame } from './service';

/** Операции администратора над играми, командами и паролями. Каждая — понятный отказ исключением GameStateError / NotFoundError. */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: string): boolean => UUID.test(v);

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // без похожих символов: l, i, o, 0, 1

/** Пароль команды: 6 знаков из алфавита без похожих символов; хранится только его хэш. */
export function generatePassword(): string {
  return Array.from(randomBytes(6), (b) => ALPHABET[b % ALPHABET.length]).join('');
}

const gameRow = (r: Record<string, unknown>): AdminGameRow => ({
  id: r.id as string, name: r.name as string, status: r.status as AdminGameRow['status'],
  day: r.current_day as number, totalDays: r.total_days as number, teams: r.teams as number,
  lessonEnd: r.lesson_end ? new Date(r.lesson_end as string).toISOString() : null,
  createdAt: new Date(r.created_at as string).toISOString(),
});

/** Одна игра (null — нет такой). */
export async function getGameRow(sql: Sql, gameId: string): Promise<AdminGameRow | null> {
  if (!isUuid(gameId)) return null;
  const rows = await sql`
    select g.id, g.name, g.status, g.current_day, g.total_days, g.lesson_end, g.created_at,
           (select count(*)::int from banker.banks b where b.game_id = g.id) as teams
    from banker.games g where g.id = ${gameId}`;
  return rows.length ? gameRow(rows[0]) : null;
}

/**
 * Удаляет игру целиком: банки, проводки, сделки, заявки, новости и журнал уходят каскадом.
 * Название должно совпасть (без учёта крайних пробелов и регистра) — иначе InputError и ничего не меняется.
 * Сессии команд этой игры перестают действовать: их банков больше нет.
 */
export async function deleteGame(sql: Sql, gameId: string, confirmName: string): Promise<void> {
  const game = await getGameRow(sql, gameId);
  if (!game) throw new NotFoundError('Игра не найдена.');
  if (confirmName.trim().toLocaleLowerCase('ru') !== game.name.trim().toLocaleLowerCase('ru')) {
    throw new InputError(`Название не совпадает. Чтобы удалить игру, введите её название: «${game.name}».`);
  }
  await sql`delete from banker.games where id = ${gameId}`;
}

/** Все игры, свежие сверху. */
export async function listGames(sql: Sql): Promise<AdminGameRow[]> {
  const rows = await sql`
    select g.id, g.name, g.status, g.current_day, g.total_days, g.lesson_end, g.created_at,
           (select count(*)::int from banker.banks b where b.game_id = g.id) as teams
    from banker.games g order by g.created_at desc, g.id limit 200`;
  return rows.map(gameRow);
}

/**
 * Создаёт игру-черновик с командами; у каждой — стартовый банк и случайный пароль (возвращается один раз).
 * Если на каком-то шаге случилась ошибка, недосозданная игра удаляется целиком.
 */
export async function createGameWithTeams(
  sql: Sql, p: { name: string; totalDays: number; teams: string[] },
): Promise<{ gameId: string; teams: { bankId: string; name: string; password: string }[] }> {
  const { gameId } = await createGame(sql, { name: p.name, totalDays: p.totalDays, seed: 1 + randomInt(1_000_000) });
  try {
    const teams: { bankId: string; name: string; password: string }[] = [];
    for (const name of p.teams) {
      const password = generatePassword();
      const { bankId } = await addBank(sql, gameId, { name, passwordHash: await hashPasswordAsync(password) });
      teams.push({ bankId, name, password });
    }
    return { gameId, teams };
  } catch (e) {
    await sql`delete from banker.games where id = ${gameId}`;
    throw e;
  }
}

/** Добавляет команду в игру-черновик. */
export async function addTeam(sql: Sql, gameId: string, name: string): Promise<{ bankId: string; name: string; password: string }> {
  if (!isUuid(gameId)) throw new NotFoundError('Игра не найдена.');
  const [g] = await sql`select status from banker.games where id = ${gameId}`;
  if (!g) throw new NotFoundError('Игра не найдена.');
  if (g.status !== 'draft') throw new GameStateError('Команды можно добавлять только до начала игры.');
  const names = await sql`select name from banker.banks where game_id = ${gameId}`;
  if (names.some((r) => (r.name as string).toLocaleLowerCase('ru') === name.toLocaleLowerCase('ru'))) {
    throw new GameStateError('Команда с таким названием уже есть в этой игре.');
  }
  const password = generatePassword();
  const { bankId } = await addBank(sql, gameId, { name, passwordHash: await hashPasswordAsync(password) });
  return { bankId, name, password };
}

/**
 * Добавляет бота в игру-черновик: обычный банк со стартовым балансом, которым играют простые правила (src/server/bot.ts).
 * В игре не больше одного бота. Входа в бот-банк нет: пароль у него «пустой» и не подходит ни к чему.
 */
export async function addBot(sql: Sql, gameId: string, style: BotStyle): Promise<{ bankId: string; name: string; style: BotStyle }> {
  if (!isBotStyle(style)) throw new InputError('Выберите стиль бота из списка.');
  if (!isUuid(gameId)) throw new NotFoundError('Игра не найдена.');
  const [g] = await sql`select status from banker.games where id = ${gameId}`;
  if (!g) throw new NotFoundError('Игра не найдена.');
  if (g.status !== 'draft') throw new GameStateError('Бота можно добавить только до начала игры.');
  const rows = await sql`select name, is_bot from banker.banks where game_id = ${gameId}`;
  if (rows.some((r) => r.is_bot)) throw new GameStateError('В игре уже есть бот: в одной игре он может быть только один.');
  const name = BOT_STYLES[style].title;
  if (rows.some((r) => (r.name as string).toLocaleLowerCase('ru') === name.toLocaleLowerCase('ru'))) {
    throw new GameStateError(`Команда «${name}» уже есть в этой игре: переименуйте её или выберите другой стиль бота.`);
  }
  const { bankId } = await addBank(sql, gameId, { name, passwordHash: BOT_NO_LOGIN, botStyle: style });
  return { bankId, name, style };
}

/** Хэш, который не подходит ни к какому паролю (verifyPassword разбирает только формат scrypt$соль$хэш). */
const BOT_NO_LOGIN = 'bot$no-login';

/**
 * Закрывает день так же, как closeDay, но перед этим боты игры проводят свои операции дня. Бот играет только в идущей игре
 * и только если номер дня верный (иначе закрытие всё равно отклонится); сбой бота день закрыть не мешает.
 */
export async function closeDayWithBots(sql: Sql, gameId: string, expectedDay?: number): ReturnType<typeof closeDay> {
  const [g] = await sql`select status, current_day, total_days from banker.games where id = ${gameId}`;
  if (g && g.status === 'running' && g.current_day <= g.total_days && (expectedDay === undefined || expectedDay === g.current_day)) {
    await playBots(sql, gameId);
  }
  return closeDay(sql, gameId, expectedDay);
}

/** Новый пароль команды (показывается один раз). Старый пароль и все прежние входы команды перестают действовать. */
export async function resetTeamPassword(sql: Sql, bankId: string): Promise<{ password: string }> {
  if (!isUuid(bankId)) throw new NotFoundError('Команда не найдена.');
  const [own] = await sql`select is_bot from banker.banks where id = ${bankId}`;
  if (own?.is_bot) throw new GameStateError('У бота нет пароля: он не входит в игру, им играет сервер.');
  const password = generatePassword();
  const rows = await sql`update banker.banks set password_hash = ${await hashPasswordAsync(password)}, session_epoch = session_epoch + 1 where id = ${bankId} returning id`;
  if (!rows.length) throw new NotFoundError('Команда не найдена.');
  return { password };
}

/** Проверяет, что игра существует; мусорный и неизвестный адрес — одинаково «Игра не найдена». */
export async function assertGame(sql: Sql, gameId: string): Promise<void> {
  if (!isUuid(gameId)) throw new NotFoundError('Игра не найдена.');
  const rows = await sql`select 1 from banker.games where id = ${gameId}`;
  if (!rows.length) throw new NotFoundError('Игра не найдена.');
}

/**
 * «Перейти к дню N» порциями: закрывает не больше `maxDays` дней за вызов (каждый — своей транзакцией, с проверкой дня),
 * чтобы запрос укладывался в лимит времени сервера. Состояние берётся из базы, поэтому прерванный переход продолжается с того же места.
 */
export async function advanceBatch(
  sql: Sql, gameId: string, targetDay: number, maxDays: number,
): Promise<{ closedDays: number[]; currentDay: number; done: boolean }> {
  const read = async () => {
    const [g] = await sql`select current_day, total_days from banker.games where id = ${gameId}`;
    if (!g) throw new NotFoundError('Игра не найдена.');
    return { day: g.current_day as number, total: g.total_days as number };
  };
  const start = await read();
  if (targetDay < start.day) throw new InputError(`Назад по времени перейти нельзя: сейчас день ${start.day}.`);
  if (targetDay > start.total + 1) throw new InputError(`Игра длится ${start.total} дней: можно перейти максимум к дню ${start.total + 1} (когда закрыты все дни).`);
  const closedDays: number[] = [];
  while (closedDays.length < maxDays) {
    const g = await read();
    if (g.day >= targetDay || g.day > g.total) break;
    closedDays.push((await closeDayWithBots(sql, gameId, g.day)).closedDay);
  }
  const end = await read();
  return { closedDays, currentDay: end.day, done: end.day >= targetDay || end.day > end.total };
}

/** Конец занятия через N минут от сейчас (null — убрать таймер). Только для показа игрокам. */
export async function setLessonEnd(sql: Sql, gameId: string, minutesFromNow: number | null): Promise<void> {
  const rows = minutesFromNow === null
    ? await sql`update banker.games set lesson_end = null where id = ${gameId} returning id`
    : await sql`update banker.games set lesson_end = now() + ${minutesFromNow} * interval '1 minute' where id = ${gameId} returning id`;
  if (!rows.length) throw new NotFoundError('Игра не найдена.');
}

/** Меняет параметры игры (случайные дефолты, автопроверки, показ рейтинга); возвращает итоговые значения. */
export async function setGameOptions(sql: Sql, gameId: string, patch: unknown): Promise<GameOptions> {
  return sql.begin(async (rawTx) => {
    const tx = rawTx as unknown as Sql;
    const [g] = await tx`select options from banker.games where id = ${gameId} for update`;
    if (!g) throw new NotFoundError('Игра не найдена.');
    const next = mergeOptions(mergeOptions(defaultOptions(), g.options), patch);
    await tx`update banker.games set options = ${tx.json(next as never)} where id = ${gameId}`;
    return next;
  }) as Promise<GameOptions>;
}

// ---------------------------------------------------------------- настройки и профили заёмщиков

const trimNum = (s: string) => s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
const demandText = (sum: { div(n: number): { toFixed(): string } }) => trimNum(sum.div(1e9).toFixed()).replace('.', ',');
const rateText = (fraction: { times(n: number): { toFixed(): string } }) => trimNum(fraction.times(100).toFixed()).replace('.', ',');

/** Всё для страницы настроек: каталог со значениями, заёмщики, параметры игры, курс и журнал изменений. */
export async function getSettings(sql: Sql, gameId: string): Promise<SettingsPage> {
  await assertGame(sql, gameId);
  const ctx = await loadGame(sql, gameId);
  const logRows = await sql`select id::int as id, day, changes, created_at from banker.settings_log where game_id = ${gameId} order by id desc limit 100`;
  const log: SettingsLogRow[] = logRows.map((r) => ({
    id: r.id as number, day: r.day as number, author: String((r.changes as { author?: string }).author ?? 'admin'),
    items: ((r.changes as { items?: AppliedChange[] }).items ?? []), createdAt: new Date(r.created_at as string).toISOString(),
  }));
  return {
    settings: describeSettings(ctx.config),
    borrowers: ctx.borrowers.map((b) => ({
      id: b.id, name: b.name, sector: b.sector, rating: b.rating, demandLimit: demandText(b.demandLimit), maxRatePercent: rateText(b.maxRateBase),
    })),
    options: ctx.options, fxRate: ctx.fxRate.toString(), log,
  };
}

/**
 * Применяет пакет изменений настроек «всё или ничего»: блокировка игры, проверка, запись различия с настройками по
 * умолчанию и строка журнала (день, автор, было → стало). Действует на новые операции; открытые сделки не меняются.
 */
export async function updateSettings(
  sql: Sql, gameId: string, changes: Record<string, string>, author: string,
): Promise<{ applied: AppliedChange[] } | { errors: SettingError[] }> {
  await assertGame(sql, gameId);
  return sql.begin(async (rawTx) => {
    const tx = rawTx as unknown as Sql;
    const ctx = await loadGame(tx, gameId, { lock: 'update' });
    if (ctx.status === 'finished') throw new GameStateError('Игра завершена: настройки менять нельзя.');
    const r = applySettings(ctx.config, changes);
    if (!r.ok) return { errors: r.errors };
    if (r.applied.length === 0) return { applied: [] };
    await tx`update banker.games set config = ${tx.json(configDiff(defaultConfig(), r.config) as never)} where id = ${gameId}`;
    await tx`insert into banker.settings_log (game_id, day, changes) values (${gameId}, ${ctx.day}, ${tx.json({ author, items: r.applied } as never)})`;
    return { applied: r.applied };
  }) as Promise<{ applied: AppliedChange[] } | { errors: SettingError[] }>;
}

/** Меняет профиль заёмщика (рейтинг, спрос, максимальную ставку); каждое изменённое поле — в журнале одной записью. */
export async function updateBorrower(sql: Sql, gameId: string, borrowerId: string, patch: BorrowerPatch, author: string): Promise<void> {
  await assertGame(sql, gameId);
  await sql.begin(async (rawTx) => {
    const tx = rawTx as unknown as Sql;
    const [g] = await tx`select status, current_day from banker.games where id = ${gameId} for update`;
    if (g.status === 'finished') throw new GameStateError('Игра завершена: настройки менять нельзя.');
    const [b] = await tx`select name, rating, demand_limit::text as demand, max_rate_base::text as rate from banker.borrowers where game_id = ${gameId} and id = ${borrowerId} for update`;
    if (!b) throw new NotFoundError('Заёмщик не найден.');
    const name = b.name as string;
    const items: AppliedChange[] = [];
    if (patch.rating !== undefined && patch.rating !== b.rating) {
      items.push({ path: `borrower.${borrowerId}.rating`, label: `«${name}»: рейтинг`, from: b.rating as string, to: patch.rating });
    }
    if (patch.demandLimit !== undefined && !patch.demandLimit.eq(b.demand as string)) {
      items.push({ path: `borrower.${borrowerId}.demandLimit`, label: `«${name}»: спрос, млрд`, from: demandText(D(b.demand as string)), to: demandText(patch.demandLimit) });
    }
    if (patch.maxRateBase !== undefined && !patch.maxRateBase.eq(b.rate as string)) {
      items.push({ path: `borrower.${borrowerId}.maxRate`, label: `«${name}»: максимальная ставка, %`, from: rateText(D(b.rate as string)), to: rateText(patch.maxRateBase) });
    }
    if (!items.length) return;
    await tx`update banker.borrowers set rating = ${patch.rating ?? (b.rating as string)},
      demand_limit = ${(patch.demandLimit ?? D(b.demand as string)).toFixed(2)}, max_rate_base = ${(patch.maxRateBase ?? D(b.rate as string)).toFixed(8)}
      where game_id = ${gameId} and id = ${borrowerId}`;
    await tx`insert into banker.settings_log (game_id, day, changes) values (${gameId}, ${g.current_day}, ${tx.json({ author, items } as never)})`;
  });
}

// ---------------------------------------------------------------- события

/** Что нужно знать для разбора события: банки и заёмщики игры и текущий день. События допустимы только в идущей игре (или на паузе). */
export async function loadEventContext(sql: Sql, gameId: string): Promise<EventKnown> {
  const g = await getGameRow(sql, gameId);
  if (!g) throw new NotFoundError('Игра не найдена.');
  if (g.status === 'draft') throw new GameStateError('Игра ещё не начата: нажмите «Начать игру», и события станут доступны.');
  if (g.status === 'finished') throw new GameStateError('Игра завершена: события больше недоступны.');
  const banks = await sql`select id from banker.banks where game_id = ${gameId}`;
  const borrowers = await sql`select id from banker.borrowers where game_id = ${gameId}`;
  return { bankIds: new Set(banks.map((r) => r.id as string)), borrowerIds: new Set(borrowers.map((r) => r.id as string)), day: g.day };
}

/** Проведённые события игры: новые сверху, с русским названием и описанием (не больше 300). */
export async function listEvents(sql: Sql, gameId: string): Promise<AdminEventRow[]> {
  await assertGame(sql, gameId);
  const rows = await sql`select id, day, type, params, created_at from banker.events where game_id = ${gameId} order by created_at desc, id desc limit 300`;
  const banks = await sql`select id, name from banker.banks where game_id = ${gameId}`;
  const borrowers = await sql`select id, name from banker.borrowers where game_id = ${gameId}`;
  const names = {
    banks: new Map(banks.map((r) => [r.id as string, r.name as string] as const)),
    borrowers: new Map(borrowers.map((r) => [r.id as string, r.name as string] as const)),
  };
  return rows.map((r) => {
    const params = (r.params ?? {}) as Record<string, unknown>;
    const { title, description } = describeEvent(r.type as string, params, names);
    return {
      id: r.id as string, day: r.day as number, type: r.type as string, title, description,
      auto: params.auto === true, createdAt: new Date(r.created_at as string).toISOString(),
    };
  });
}

// ---------------------------------------------------------------- журнал операций

const FOLD_FROM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZАБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ';
const FOLD_TO = FOLD_FROM.toLowerCase();

/**
 * Журнал проводок всех банков игры (новые сверху, страницы по курсору `before` = номер последней показанной записи).
 * Поиск по описанию не зависит от языка базы: строчные и прописные буквы сводятся таблицей, а не функцией `lower`.
 */
export async function queryJournal(sql: Sql, gameId: string, f: JournalFilter): Promise<JournalPage> {
  await assertGame(sql, gameId);
  if (f.bankId) {
    const own = await sql`select 1 from banker.banks where id = ${f.bankId} and game_id = ${gameId}`;
    if (!own.length) throw new InputError('Этот банк не участвует в игре: выберите банк из списка.');
  }
  const limit = f.limit ?? 100;
  const group = f.group ?? 'all';
  const playerKinds = kindsOfGroup('player');
  const listed = group === 'player' || group === 'payments' || group === 'fines' ? kindsOfGroup(group) : null;
  const others = group === 'system' ? [...playerKinds, ...kindsOfGroup('payments'), ...kindsOfGroup('fines')] : null;
  // стартовые сделки банка (открывающие остатки) — не операции игрока: как и в «Истории» игрока, они относятся к служебным
  const opening = sql`exists (select 1 from banker.deals od where od.id = e.deal_id and od.meta->>'opening' = 'true')`;
  const needle = f.text ? f.text.toLowerCase() : null;
  // сначала выбираются нужные проводки (все условия — только по проводке и банку), потом суммируются строки лишь этих
  // limit + 1 проводок, а не всех проводок игры; номер проводки уникален, поэтому строки и порядок — те же
  const rows = await sql`
    with picked as (
      select e.id, e.seq, e.day, e.bank_id, b.name as bank_name, e.kind, e.memo
      from banker.entries e
      join banker.banks b on b.id = e.bank_id
      where b.game_id = ${gameId}
      ${f.bankId ? sql`and e.bank_id = ${f.bankId}` : sql``}
      ${listed ? sql`and e.kind = any(${listed as string[]})` : sql``}
      ${group === 'player' ? sql`and not ${opening}` : sql``}
      ${others ? sql`and (not (e.kind = any(${others as string[]})) or (e.kind = any(${playerKinds as string[]}) and ${opening}))` : sql``}
      ${f.fromDay !== undefined ? sql`and e.day >= ${f.fromDay}` : sql``}
      ${f.toDay !== undefined ? sql`and e.day <= ${f.toDay}` : sql``}
      ${f.before !== undefined ? sql`and e.seq < ${f.before}` : sql``}
      ${needle ? sql`and position(${needle} in translate(e.memo, ${FOLD_FROM}, ${FOLD_TO})) > 0` : sql``}
      order by e.seq desc
      limit ${limit + 1}
    )
    select p.seq::text as seq, p.day, p.bank_id, p.bank_name, p.kind, p.memo,
           coalesce(sum(l.amount) filter (where l.account = 'CASH'), 0)::text as cash,
           coalesce(sum(l.amount) filter (where l.amount > 0), 0)::text as amount
    from picked p
    left join banker.entry_lines l on l.entry_id = p.id
    group by p.id, p.seq, p.day, p.bank_id, p.bank_name, p.kind, p.memo
    order by p.seq desc`;
  const page = rows.slice(0, limit).map((r) => {
    const cash = D(r.cash as string);
    return {
      seq: Number(r.seq), day: r.day as number, bankId: r.bank_id as string, bankName: r.bank_name as string,
      kind: r.kind as string, kindLabel: kindLabel(r.kind as string), memo: r.memo as string,
      cash: cash.isZero() ? null : cash.toFixed(2), amount: D(r.amount as string).toFixed(2),
    };
  });
  return { rows: page, nextBefore: rows.length > limit ? page[page.length - 1].seq : null };
}
