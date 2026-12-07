/**
 * Стенд для ручной проверки: создаёт игру «Демо» на четыре банка, запускает её и печатает пароли команд.
 *
 *   DATABASE_URL=postgres://… npm run dev:seed            # база уже подготовлена (db/schema.sql выполнен)
 *   DATABASE_URL=postgres://… npm run dev:seed -- --init  # сначала выполнить db/schema.sql (он безопасно повторяется)
 *
 * Остальные параметры: APP_URL (адрес сайта для подсказки, по умолчанию http://localhost:3000).
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hashPassword } from '../src/server/auth';
import { createSql } from '../src/server/db';
import { addBank, createGame, startGame } from '../src/server/service';

const TEAMS = ['Альфа', 'Бета', 'Гамма', 'Дельта'];
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // без похожих букв и цифр: l, i, o, 0, 1

const password = (): string => Array.from(randomBytes(6), (b) => ALPHABET[b % ALPHABET.length]).join('');

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('Не задана переменная окружения DATABASE_URL (строка подключения к Supabase Postgres).');
    process.exit(1);
  }
  const sql = createSql(url, { max: 1 });
  try {
    if (process.argv.includes('--init')) {
      await sql.unsafe(readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));
      console.log('Схема базы данных применена.');
    }
    const { gameId } = await createGame(sql, { name: 'Демо', totalDays: 30, seed: Math.floor(Math.random() * 1_000_000) + 1 });
    const rows: [string, string][] = [];
    for (const team of TEAMS) {
      const pw = password();
      await addBank(sql, gameId, { name: team, passwordHash: hashPassword(pw) });
      rows.push([team, pw]);
    }
    await startGame(sql, gameId);
    const site = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');
    console.log(`\nИгра «Демо» создана и запущена (день 1 из 30). Вход для команд: ${site}/\n`);
    console.log('Команда   Пароль');
    for (const [team, pw] of rows) console.log(`${team.padEnd(9)} ${pw}`);
    console.log('\nВремя в игре двигает администратор (закрытие дня) — панель появится на следующем этапе.');
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
