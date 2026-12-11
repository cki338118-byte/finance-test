import { adminConfigured } from '@/server/auth';
import { json } from '@/server/http';
import { getSql } from '@/server/runtime';

export const dynamic = 'force-dynamic';

const PROBE_MS = 6_000;

/** Проверка с ограничением по времени: недоступная база не должна повесить страницу проверки. */
function within<T>(work: PromiseLike<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), PROBE_MS);
    work.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

/**
 * «Всё ли настроено после развёртывания»: четыре признака «да/нет» без значений переменных и текстов ошибок
 * (адрес базы и пароли в ответ не попадают). 200 — всё в порядке, 503 — чего-то не хватает.
 * Схема проверяется по самым новым столбцам и таблицам: устаревшая схема даёт «нет».
 */
export async function GET(): Promise<Response> {
  const secret = process.env.SESSION_SECRET;
  const checks = { database: false, schema: false, sessionSecret: typeof secret === 'string' && secret.length >= 24, adminPassword: adminConfigured() };
  try {
    const sql = getSql();
    await within(sql`select 1`);
    checks.database = true;
    try {
      await within(sql`select session_epoch, version, is_bot, bot_style, low_capital_streak from banker.banks limit 0`);
      await within(sql`select nextval('banker.bank_version_seq') where false`);
      await within(sql`select 'banker.bump_bank_version'::regproc`);
      await within(sql`select options from banker.games limit 0`);
      await within(sql`select at from banker.login_attempts limit 0`);
      await within(sql`select changes from banker.settings_log limit 0`);
      checks.schema = true;
    } catch { /* схема не применена или устарела */ }
  } catch { /* база недоступна или адрес не задан */ }
  const ok = Object.values(checks).every(Boolean);
  return json({ ok, checks }, ok ? 200 : 503);
}
