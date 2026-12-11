import postgres from 'postgres';

export type Sql = postgres.Sql;

/**
 * Подключение к Postgres (Supabase). Для Vercel — одно соединение на экземпляр функции;
 * `prepare: false` нужен для Supabase pooler в режиме transaction (порт 6543).
 */
export function createSql(url: string, opts: { max?: number } = {}): Sql {
  return postgres(url, { max: opts.max ?? 1, prepare: false, onnotice: () => {}, idle_timeout: 20, connect_timeout: 10, max_lifetime: 60 * 5 });
}
