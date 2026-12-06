import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postgres from 'postgres';

export type Sql = postgres.Sql;

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? '';

const SCHEMA_FILE = join(__dirname, '..', '..', 'db', 'schema.sql');

/** Подключение к тестовой базе с чистой схемой banker (создаётся из db/schema.sql). */
export async function freshDb(): Promise<Sql> {
  const sql = postgres(TEST_DATABASE_URL, { max: 10, onnotice: () => {}, prepare: false });
  await sql.unsafe('drop schema if exists banker cascade');
  await sql.unsafe(readFileSync(SCHEMA_FILE, 'utf8'));
  return sql;
}
