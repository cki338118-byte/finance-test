/**
 * Применяет схему базы данных (`db/schema.sql`) к базе из переменной окружения DATABASE_URL.
 * Безопасно повторяется: схема написана на `create … if not exists`, данные не стираются.
 *
 *   DATABASE_URL=postgres://… npm run db:init
 *
 * Строка подключения и пароль в вывод не попадают.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createSql } from '../src/server/db';

export async function initDatabase(url: string): Promise<void> {
  const sql = createSql(url, { max: 1 });
  try {
    await sql.unsafe(readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('Не задана переменная окружения DATABASE_URL (строка подключения к базе, см. docs/deploy.md).');
    process.exit(1);
  }
  try {
    await initDatabase(url);
    console.log('Схема базы данных применена (команду можно запускать повторно: данные не стираются).');
  } catch (e) {
    const code = (e as { code?: string }).code ?? (e as Error).name;
    console.error(`Не удалось применить схему (${code}). Проверьте строку подключения DATABASE_URL и доступ к базе.`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
