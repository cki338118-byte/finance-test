/**
 * Проверка развёрнутого сайта: `npm run check:deploy -- https://адрес-сайта`.
 * Смотрит `/api/health`, страницы входа и закрытость панели; если задана переменная CHECK_ADMIN_PASSWORD, проверяет и вход
 * администратора (пароль берётся только из переменной окружения, в вывод не попадает). Ничего не создаёт и не меняет.
 */
import { pathToFileURL } from 'node:url';

export interface CheckLine { ok: boolean; text: string }
export interface CheckResult { ok: boolean; lines: CheckLine[] }

const HEALTH_HINTS: Record<string, string> = {
  database: 'нет связи с базой данных — проверьте DATABASE_URL (строка подключения Supabase, порт 6543)',
  schema: 'в базе нет нужных таблиц или схема устарела — выполните npm run db:init',
  sessionSecret: 'не задан SESSION_SECRET (не короче 24 знаков)',
  adminPassword: 'не задан ADMIN_PASSWORD (не короче 8 знаков)',
};

export async function checkDeployment(baseUrl: string, o: { adminPassword?: string } = {}): Promise<CheckResult> {
  const lines: CheckLine[] = [];
  const done = (): CheckResult => ({ ok: lines.length > 0 && lines.every((l) => l.ok), lines });
  const add = (ok: boolean, text: string) => { lines.push({ ok, text }); };

  let root: string;
  try {
    const u = new URL(baseUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
    root = u.origin;
  } catch {
    add(false, 'Адрес сайта указан неверно: нужен полный адрес, например https://banker.vercel.app');
    return done();
  }

  const fetchPath = (path: string, init: RequestInit = {}) => fetch(`${root}${path}`, { redirect: 'manual', signal: AbortSignal.timeout(20_000), ...init });

  try {
    const res = await fetchPath('/api/health');
    const body = (await res.json().catch(() => null)) as { ok?: boolean; checks?: Record<string, boolean> } | null;
    if (res.status === 200 && body?.ok) add(true, 'Сайт и база данных работают: все настройки на месте (/api/health).');
    else if (body?.checks) for (const [name, ok] of Object.entries(body.checks)) { if (!ok) add(false, `Не хватает настройки: ${HEALTH_HINTS[name] ?? name}.`); }
    else add(false, `Проверка /api/health вернула неожиданный ответ (код ${res.status}): сайт развёрнут не полностью.`);
  } catch {
    add(false, `Сайт не отвечает по адресу ${root}: проверьте адрес и что развёртывание завершилось.`);
    return done();
  }

  const page = async (path: string, mustHave: string, okText: string, failText: string) => {
    try {
      const res = await fetchPath(path);
      const text = res.status === 200 ? await res.text() : '';
      add(res.status === 200 && text.includes(mustHave), res.status === 200 && text.includes(mustHave) ? okText : `${failText} (код ${res.status}).`);
    } catch { add(false, `${failText}.`); }
  };
  await page('/', 'Вход для команды', 'Страница входа команды открывается.', 'Страница входа команды не открылась');
  await page('/admin/login', 'Панель преподавателя', 'Страница входа преподавателя открывается.', 'Страница входа преподавателя не открылась');
  try {
    const res = await fetchPath('/admin');
    const to = res.headers.get('location') ?? '';
    add(res.status >= 300 && res.status < 400 && to.includes('/admin/login'), res.status >= 300 && res.status < 400 && to.includes('/admin/login') ? 'Панель преподавателя закрыта без входа.' : `Панель преподавателя открыта без входа (код ${res.status}) — это ошибка защиты.`);
  } catch { add(false, 'Не удалось проверить, закрыта ли панель без входа.'); }

  if (o.adminPassword) {
    try {
      const login = await fetchPath('/api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: o.adminPassword }) });
      const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
      if (login.status !== 200 || !cookie) {
        add(false, `Вход администратора не удался (код ${login.status}): проверьте пароль — он должен совпадать с ADMIN_PASSWORD на сайте.`);
      } else {
        const games = await fetchPath('/api/admin/games', { headers: { cookie } });
        add(games.status === 200, games.status === 200 ? 'Вход администратора работает, список игр открывается.' : `Вход администратора прошёл, но список игр не открылся (код ${games.status}).`);
      }
    } catch { add(false, 'Вход администратора не удался: сайт не ответил.'); }
  }
  return done();
}

async function main(): Promise<void> {
  const url = process.argv[2];
  if (!url) {
    console.error('Укажите адрес сайта: npm run check:deploy -- https://адрес-сайта\nПароль администратора (по желанию) — в переменной CHECK_ADMIN_PASSWORD.');
    process.exit(2);
  }
  const result = await checkDeployment(url, { adminPassword: process.env.CHECK_ADMIN_PASSWORD || undefined });
  for (const l of result.lines) console.log(`${l.ok ? '✓' : '✗'} ${l.text}`);
  console.log(result.ok ? '\nВсё в порядке: сайт готов к занятию.' : '\nЕсть проблемы: исправьте строки с ✗ и запустите проверку снова.');
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
