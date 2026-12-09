import { createSql, type Sql } from './db';

type Cache = { pools: Map<string, Sql> };
const g = globalThis as unknown as { __bankerRuntime?: Cache };
const cache: Cache = (g.__bankerRuntime ??= { pools: new Map() });

/** Подключение к базе (одно на строку DATABASE_URL в рамках процесса; в Vercel — на экземпляр функции). */
export function getSql(): Sql {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Не задана переменная окружения DATABASE_URL');
  let sql = cache.pools.get(url);
  if (!sql) {
    sql = createSql(url, { max: 10 });
    cache.pools.set(url, sql);
  }
  return sql;
}

/** Секрет подписи сессий: длинная случайная строка в SESSION_SECRET. */
export function getSecret(): string {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 24) throw new Error('Секрет сессии (SESSION_SECRET) не задан или короче 24 символов');
  return s;
}

/** Закрывает соединения (для тестов). */
export async function closeRuntime(): Promise<void> {
  const pools = [...cache.pools.values()];
  cache.pools.clear();
  await Promise.all(pools.map((p) => p.end({ timeout: 5 })));
}
