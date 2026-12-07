import { findBankForLogin, sessionCookie, signSession } from '@/server/auth';
import { fail, isHttps, json, readJson } from '@/server/http';
import { getSecret, getSql } from '@/server/runtime';
import { checkThrottle, clearFailures, recordFailure, throttledResponse, throttleKey } from '@/server/throttle';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  try {
    const body = await readJson(req);
    if (!body.ok) return body.response;
    const v = body.value as Record<string, unknown> | null;
    const okShape = v && typeof v === 'object' && !Array.isArray(v)
      && Object.keys(v).every((k) => k === 'team' || k === 'password')
      && typeof v.team === 'string' && typeof v.password === 'string'
      && v.team.length >= 1 && v.team.length <= 100 && v.password.length >= 1 && v.password.length <= 200;
    if (!okShape) return fail(400, 'bad_request', 'Укажите название команды и пароль.');
    const sql = getSql();
    const throttleId = throttleKey('team', v.team as string, req);
    const limit = await checkThrottle(sql, throttleId);
    if (limit.blocked) return throttledResponse(limit.retryAfterSec);
    const found = await findBankForLogin(sql, v.team as string, v.password as string);
    if (!found) {
      await recordFailure(sql, throttleId);
      return fail(401, 'bad_credentials', 'Неверное название команды или пароль.');
    }
    await clearFailures(sql, throttleId);
    const token = await signSession({ bankId: found.bankId, gameId: found.gameId, epoch: found.epoch }, getSecret());
    return json({ ok: true, bank: { name: found.name } }, 200, { 'set-cookie': sessionCookie(token, { secure: isHttps(req) }) });
  } catch (e) {
    console.error('[banker] ошибка входа:', e);
    return fail(500, 'server_error', 'Что-то пошло не так. Попробуйте ещё раз.');
  }
}
