import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postgres from 'postgres';

export type Sql = postgres.Sql;

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? '';

const SCHEMA_FILE = join(__dirname, '..', '..', 'db', 'schema.sql');
const databases = new WeakMap<Sql, string>();
const urls = new WeakMap<Sql, string>();

/** Строка подключения к временной базе, созданной freshDb(). */
export function urlOf(sql: Sql): string {
  const u = urls.get(sql);
  if (!u) throw new Error('База создана не через freshDb()');
  return u;
}

const quiet = { onnotice: () => {}, prepare: false } as const;

/** Служебное подключение (создание и удаление временных баз) идёт через базу postgres, а не через тестовую. */
function adminUrl(): string {
  const url = new URL(TEST_DATABASE_URL);
  url.pathname = '/postgres';
  return url.toString();
}

/**
 * Для каждого тестового файла создаётся своя отдельная база с чистой схемой banker (из db/schema.sql):
 * файлы тестов идут параллельно и не должны мешать друг другу. Закрывать через closeDb().
 */
export async function freshDb(): Promise<Sql> {
  const name = `banker_t_${randomUUID().replace(/-/g, '')}`;
  const admin = postgres(adminUrl(), { ...quiet, max: 1 });
  await admin.unsafe(`create database ${name}`);
  await admin.end();
  const url = new URL(TEST_DATABASE_URL);
  url.pathname = `/${name}`;
  const sql = postgres(url.toString(), { ...quiet, max: 10 });
  await sql.unsafe(readFileSync(SCHEMA_FILE, 'utf8'));
  databases.set(sql, name);
  urls.set(sql, url.toString());
  return sql;
}

/** Закрывает соединения и удаляет базу, созданную freshDb(). */
export async function closeDb(sql: Sql): Promise<void> {
  const name = databases.get(sql);
  await sql.end({ timeout: 5 });
  if (!name) return;
  const admin = postgres(adminUrl(), { ...quiet, max: 1 });
  await admin.unsafe(`drop database if exists ${name} with (force)`);
  await admin.end();
}
