import type { Sql } from './db';

/**
 * Ограничение попыток входа: не больше 10 неудач за 10 минут на ключ «команда + адрес» (или «администратор + адрес»).
 * Хранится в базе (`login_attempts`), потому что на Vercel каждый запрос может обслуживать другой экземпляр функции.
 */
const MAX_FAILURES = 10;
const WINDOW_MINUTES = 10;

const clip = (s: string, n: number) => s.slice(0, n);

/** Ключ ограничения. Название команды — без учёта регистра и пробелов по краям; адрес — первый из x-forwarded-for. */
export function throttleKey(kind: 'team' | 'admin', name: string, req: Request): string {
  const ip = clip((req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'local', 64);
  return kind === 'admin' ? `admin|${ip}` : `team:${clip(name.trim().toLocaleLowerCase('ru'), 100)}|${ip}`;
}

/** Заблокирован ли ключ. Заодно удаляет записи старше часа. */
export async function checkThrottle(sql: Sql, key: string): Promise<{ blocked: false } | { blocked: true; retryAfterSec: number }> {
  await sql`delete from banker.login_attempts where at < now() - interval '1 hour'`;
  const [r] = await sql`
    select count(*)::int as n,
           greatest(1, ceil(extract(epoch from (min(at) + ${WINDOW_MINUTES} * interval '1 minute' - now()))))::int as retry
    from banker.login_attempts where key = ${key} and at > now() - ${WINDOW_MINUTES} * interval '1 minute'`;
  return (r.n as number) >= MAX_FAILURES ? { blocked: true, retryAfterSec: r.retry as number } : { blocked: false };
}

export async function recordFailure(sql: Sql, key: string): Promise<void> {
  await sql`insert into banker.login_attempts (key) values (${key})`;
}

export async function clearFailures(sql: Sql, key: string): Promise<void> {
  await sql`delete from banker.login_attempts where key = ${key}`;
}

/** Ответ «слишком много попыток» с понятным сроком ожидания. */
export function throttledResponse(retryAfterSec: number): Response {
  const minutes = Math.max(1, Math.ceil(retryAfterSec / 60));
  return new Response(
    JSON.stringify({ error: { code: 'too_many_attempts', message: `Слишком много попыток входа. Подождите ${minutes} мин и попробуйте снова.` } }),
    { status: 429, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'retry-after': String(retryAfterSec) } },
  );
}
