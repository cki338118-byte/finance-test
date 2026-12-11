import { adminConfigured, adminCookie, checkAdminPassword, signAdminSession } from '@/server/auth';
import { fail, isHttps, json, readJson } from '@/server/http';
import { getSecret, getSql } from '@/server/runtime';
import { checkThrottle, clearFailures, recordFailure, throttledResponse, throttleKey } from '@/server/throttle';

export const dynamic = 'force-dynamic';

/** Вход администратора по паролю из переменной окружения ADMIN_PASSWORD. */
export async function POST(req: Request): Promise<Response> {
  try {
    if (!adminConfigured()) {
      return fail(503, 'admin_not_configured', 'Вход администратора не настроен: задайте переменную окружения ADMIN_PASSWORD (не короче 8 знаков).');
    }
    const body = await readJson(req);
    if (!body.ok) return body.response;
    const v = body.value as Record<string, unknown> | null;
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => k !== 'password') || typeof v.password !== 'string' || v.password.length < 1) {
      return fail(400, 'bad_request', 'Укажите пароль.');
    }
    const sql = getSql();
    const throttleId = throttleKey('admin', '', req);
    const limit = await checkThrottle(sql, throttleId);
    if (limit.blocked) return throttledResponse(limit.retryAfterSec);
    if (v.password.length > 1000 || !checkAdminPassword(v.password)) {
      await recordFailure(sql, throttleId);
      return fail(401, 'bad_credentials', 'Неверный пароль.');
    }
    await clearFailures(sql, throttleId);
    const token = await signAdminSession(getSecret());
    return json({ ok: true }, 200, { 'set-cookie': adminCookie(token, { secure: isHttps(req) }) });
  } catch (e) {
    console.error('[banker] ошибка входа администратора:', e);
    return fail(500, 'server_error', 'Что-то пошло не так. Попробуйте ещё раз.');
  }
}
