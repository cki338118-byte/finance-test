import { readSessionToken, verifySession } from './auth';
import type { Sql } from './db';
import { getSecret, getSql } from './runtime';
import { GameStateError, RoundBalanceError, StaleDay } from './service';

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

export interface BankCall { req: Request; bankId: string; gameId: string; sql: Sql }

function mapError(e: unknown): Response {
  if (e instanceof GameStateError) return fail(409, 'game_state', e.message);
  if (e instanceof StaleDay) return fail(409, 'stale_day', e.message);
  if (e instanceof RoundBalanceError) return fail(409, 'balance_mismatch', e.message);
  console.error('[banker] необработанная ошибка API:', e);
  return fail(500, 'server_error', 'Что-то пошло не так. Попробуйте ещё раз.');
}

/**
 * Оборачивает обработчик, которому нужен вошедший банк: проверяет подписанную cookie, существование банка
 * в игре из сессии и переводит исключения в понятные ответы. Банк берётся ТОЛЬКО из сессии.
 */
export function withBank(handler: (call: BankCall) => Promise<Response>): (req: Request) => Promise<Response> {
  return async (req) => {
    try {
      const token = readSessionToken(req.headers.get('cookie'));
      const session = token ? await verifySession(token, getSecret()) : null;
      if (!session) return fail(401, 'unauthorized', 'Войдите в систему, чтобы продолжить.');
      const sql = getSql();
      const rows = await sql`select 1 from banker.banks where id = ${session.bankId} and game_id = ${session.gameId}`;
      if (!rows.length) return fail(401, 'unauthorized', 'Войдите в систему, чтобы продолжить.');
      return await handler({ req, bankId: session.bankId, gameId: session.gameId, sql });
    } catch (e) {
      return mapError(e);
    }
  };
}
