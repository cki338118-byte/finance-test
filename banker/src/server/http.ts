import type { Blocker } from '../engine/types';
import { readAdminToken, readSessionToken, verifyAdminSession, verifySession } from './auth';
import type { Sql } from './db';
import type { Parsed } from './inputs';
import { getSecret, getSql } from './runtime';
import { GameStateError, InputError, NotFoundError, RoundBalanceError, StaleDay } from './service';

const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

/** JSON-ответ. Decimal превращаются в строки (у Decimal есть toJSON). */
export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { ...HEADERS, ...headers } });
}

/** Ошибка в едином формате: { error: { code, message }, ...extra }. message — по-русски, для игрока. */
export function fail(status: number, code: string, message: string, extra: Record<string, unknown> = {}): Response {
  return json({ error: { code, message }, ...extra }, status);
}

export const isHttps = (req: Request): boolean =>
  new URL(req.url).protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https';

/** Читает тело запроса как JSON с ограничением размера. Мусор — 400, слишком большое — 413. */
export async function readJson(req: Request, maxBytes = 10_000): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const declared = Number(req.headers.get('content-length') ?? 0);
  if (declared > maxBytes) return { ok: false, response: fail(413, 'too_large', 'Запрос слишком большой.') };
  const text = await req.text();
  if (Buffer.byteLength(text) > maxBytes) return { ok: false, response: fail(413, 'too_large', 'Запрос слишком большой.') };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, response: fail(400, 'bad_json', 'Запрос не похож на JSON. Обновите страницу и попробуйте ещё раз.') };
  }
}

/** Читает и проверяет тело запроса: мусор — 400 с понятным текстом, большое — 413. */
export async function parsedBody<T>(req: Request, parse: (json: unknown) => Parsed<T>): Promise<{ ok: true; value: T } | { ok: false; response: Response }> {
  const raw = await readJson(req);
  if (!raw.ok) return raw;
  const parsed = parse(raw.value);
  return parsed.ok ? parsed : { ok: false, response: fail(400, 'bad_input', parsed.message) };
}

/**
 * Отказ движка → ответ: «условия изменились» — 409, «заявки нет» — 404, остальное — 422.
 * В error попадает первая причина, а все причины приходят в blockers.
 */
export function blockedResponse(blockers: Blocker[]): Response {
  const first = blockers[0] ?? { code: 'rejected', message: 'Операцию провести нельзя.' };
  const status = blockers.some((b) => b.code === 'terms_changed') ? 409 : first.code === 'order_not_found' ? 404 : 422;
  const lead = status === 409 ? blockers.find((b) => b.code === 'terms_changed')! : first;
  return fail(status, lead.code, lead.message, { blockers });
}

export interface BankCall { req: Request; bankId: string; gameId: string; sql: Sql; /** Преподаватель смотрит этот банк только на чтение. */ viewer: boolean }

function mapError(e: unknown): Response {
  if (e instanceof InputError) return fail(400, 'bad_input', e.message);
  if (e instanceof NotFoundError) return fail(404, 'not_found', e.message);
  if (e instanceof GameStateError) return fail(409, 'game_state', e.message);
  if (e instanceof StaleDay) return fail(409, 'stale_day', e.message);
  if (e instanceof RoundBalanceError) return fail(409, 'balance_mismatch', e.message);
  console.error('[banker] необработанная ошибка API:', e);
  return fail(500, 'server_error', 'Что-то пошло не так. Попробуйте ещё раз.');
}

/**
 * Оборачивает обработчик, которому нужен вошедший банк: проверяет подписанную cookie, существование банка
 * в игре из сессии и номер сессии (после смены пароля старые входы недействительны) и переводит исключения
 * в понятные ответы. Банк берётся ТОЛЬКО из сессии. С `write: true` сессия «только чтение» получает 403.
 */
export function withBank(handler: (call: BankCall) => Promise<Response>, opts: { write?: boolean } = {}): (req: Request) => Promise<Response> {
  return async (req) => {
    try {
      const token = readSessionToken(req.headers.get('cookie'));
      const session = token ? await verifySession(token, getSecret()) : null;
      if (!session) return fail(401, 'unauthorized', 'Войдите в систему, чтобы продолжить.');
      const sql = getSql();
      const rows = await sql`select session_epoch from banker.banks where id = ${session.bankId} and game_id = ${session.gameId}`;
      if (!rows.length || (rows[0].session_epoch as number) !== (session.epoch ?? 0)) return fail(401, 'unauthorized', 'Войдите в систему, чтобы продолжить.');
      if (opts.write && session.viewer) return fail(403, 'viewer_readonly', 'Вы смотрите банк как администратор: операции недоступны.');
      return await handler({ req, bankId: session.bankId, gameId: session.gameId, sql, viewer: session.viewer === true });
    } catch (e) {
      return mapError(e);
    }
  };
}

/**
 * Оборачивает обработчик администратора: нужна подписанная cookie администратора (cookie игрока не подходит).
 * Параметры адреса (`[gameId]` и т. п.) приходят вторым аргументом маршрута Next.js и передаются в `params`.
 */
export function withAdmin(
  handler: (a: { req: Request; sql: Sql; params: Record<string, string> }) => Promise<Response>,
): (req: Request, routeCtx?: { params: Promise<Record<string, string>> }) => Promise<Response> {
  return async (req, routeCtx) => {
    try {
      const token = readAdminToken(req.headers.get('cookie'));
      if (!token || !(await verifyAdminSession(token, getSecret()))) return fail(401, 'unauthorized', 'Войдите как администратор.');
      const params = routeCtx ? await routeCtx.params : {};
      return await handler({ req, sql: getSql(), params });
    } catch (e) {
      return mapError(e);
    }
  };
}
