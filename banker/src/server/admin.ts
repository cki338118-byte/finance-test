import { randomBytes, randomInt } from 'node:crypto';
import type { AdminGameRow } from '../lib/admin-types';
import { hashPassword } from './auth';
import type { Sql } from './db';
import { defaultOptions, mergeOptions, type GameOptions } from '../engine/gameOptions';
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
      const { bankId } = await addBank(sql, gameId, { name, passwordHash: hashPassword(password) });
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
  const { bankId } = await addBank(sql, gameId, { name, passwordHash: hashPassword(password) });
  return { bankId, name, password };
}

/** Новый пароль команды (показывается один раз). Старый пароль и все прежние входы команды перестают действовать. */
export async function resetTeamPassword(sql: Sql, bankId: string): Promise<{ password: string }> {
  if (!isUuid(bankId)) throw new NotFoundError('Команда не найдена.');
  const password = generatePassword();
  const rows = await sql`update banker.banks set password_hash = ${hashPassword(password)}, session_epoch = session_epoch + 1 where id = ${bankId} returning id`;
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
    closedDays.push((await closeDay(sql, gameId, g.day)).closedDay);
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
