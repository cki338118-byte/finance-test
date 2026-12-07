import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { closeDb, freshDb, urlOf, type Sql } from '../db/setup';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Page = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Browser = any;

const ROOT = join(__dirname, '..', '..');
const SECRET = 'test-secret-test-secret-test-secret-1234';

export interface App {
  url: string;
  sql: Sql;
  browser: Browser;
  /** Новая страница в отдельном контексте браузера (свои cookie). */
  newPage(opts?: { width?: number; height?: number; dark?: boolean }): Promise<Page>;
  stop(): Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

/**
 * Поднимает собранное приложение (`next start`) на свободном порту с отдельной временной базой
 * и запускает Chromium. Перед запуском нужна сборка: `npm run build`.
 */
export async function startApp(opts: { env?: Record<string, string> } = {}): Promise<App> {
  if (!existsSync(join(ROOT, '.next', 'BUILD_ID'))) throw new Error('Приложение не собрано. Сначала выполните: npm run build');
  const sql = await freshDb();
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const child: ChildProcess = spawn(process.execPath, [join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next'), 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'production', DATABASE_URL: urlOf(sql), SESSION_SECRET: SECRET, ...opts.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout?.on('data', (d) => { log += String(d); });
  child.stderr?.on('data', (d) => { log += String(d); });

  const started = Date.now();
  for (;;) {
    if (child.exitCode !== null) throw new Error(`Сервер завершился:\n${log}`);
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (r.status < 500) break;
    } catch { /* ещё не поднялся */ }
    if (Date.now() - started > 60_000) throw new Error(`Сервер не поднялся за 60 с:\n${log}`);
    await new Promise((r) => setTimeout(r, 250));
  }

  const { chromium } = createRequire(import.meta.url)('playwright');
  const browser: Browser = await chromium.launch();
  const contexts: { close(): Promise<void> }[] = [];
  return {
    url, sql, browser,
    async newPage(o = {}) {
      const ctx = await browser.newContext({ viewport: { width: o.width ?? 1280, height: o.height ?? 800 }, colorScheme: o.dark ? 'dark' : 'light', locale: 'ru-RU' });
      contexts.push(ctx);
      const page = await ctx.newPage();
      page.setDefaultTimeout(30_000); // при полном параллельном прогоне (4 процессора, десятки браузерных файлов) 15 с иногда не хватало
      return page;
    },
    async stop() {
      for (const c of contexts) await c.close().catch(() => {});
      await browser.close().catch(() => {});
      child.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 300));
      await closeDb(sql);
    },
  };
}
