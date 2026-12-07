import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';
import type { Sql } from './db';

const COOKIE = 'banker_session';
const DEFAULT_TTL = 12 * 60 * 60;
const SCRYPT = { N: 16384, r: 8, p: 1 } as const;
const KEYLEN = 64;

// ---------------------------------------------------------------- пароли

/** Хэш пароля команды: scrypt с солью. Сам пароль нигде не хранится. */
export function hashPassword(plain: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(plain.normalize('NFC'), salt, KEYLEN, SCRYPT);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

/** Проверка пароля за постоянное время. Повреждённый хэш — просто «неверно». */
export function verifyPassword(plain: string, stored: string): boolean {
  try {
    const parts = stored.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt' || !/^[0-9a-f]+$/i.test(parts[1]) || !/^[0-9a-f]+$/i.test(parts[2])) return false;
    const salt = Buffer.from(parts[1], 'hex');
    const expected = Buffer.from(parts[2], 'hex');
    if (salt.length < 8 || expected.length !== KEYLEN) return false;
    const actual = scryptSync(plain.normalize('NFC'), salt, KEYLEN, SCRYPT);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- сессии

export interface Session { bankId: string; gameId: string }

function key(secret: string): Uint8Array {
  if (secret.length < 24) throw new Error('Секрет сессии (SESSION_SECRET) слишком короткий: нужна случайная строка не короче 24 символов');
  return new TextEncoder().encode(secret);
}

/** Подписанный токен сессии (JWT HS256). */
export async function signSession(s: Session, secret: string, ttlSeconds = DEFAULT_TTL): Promise<string> {
  return new SignJWT({ bid: s.bankId, gid: s.gameId })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + ttlSeconds)
    .sign(key(secret));
}

/** Возвращает данные сессии или null (подделка, чужой секрет, срок вышел, мусор). */
export async function verifySession(token: string, secret: string): Promise<Session | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), { algorithms: ['HS256'] });
    if (typeof payload.bid !== 'string' || typeof payload.gid !== 'string' || !payload.bid || !payload.gid) return null;
    return { bankId: payload.bid, gameId: payload.gid };
  } catch {
    return null;
  }
}

/** Значение заголовка Set-Cookie: войти (token) или выйти (null). Secure включается только по запросу (https). */
export function sessionCookie(token: string | null, opts: { secure?: boolean } = {}): string {
  const base = `${COOKIE}=${token ?? ''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? DEFAULT_TTL : 0}`;
  return opts.secure ? `${base}; Secure` : base;
}

export function readSessionToken(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim() || null;
  }
  return null;
}

// ---------------------------------------------------------------- вход команды

// фиктивный хэш: чтобы неизвестная команда проверялась так же долго, как известная
const DUMMY = hashPassword('banker-dummy-password');

/**
 * Ищет банк по названию команды и паролю среди незавершённых игр (более свежая игра — раньше).
 * Регистр и пробелы по краям названия не важны. Неверный пароль и неизвестная команда неотличимы.
 */
export async function findBankForLogin(
  sql: Sql,
  team: string,
  password: string,
): Promise<{ bankId: string; gameId: string; name: string } | null> {
  const lower = (s: string) => s.trim().toLocaleLowerCase('ru');
  const wanted = lower(team);
  if (!wanted || !password) {
    verifyPassword(password, DUMMY);
    return null;
  }
  const rows = await sql`
    select b.id, b.game_id, b.name, b.password_hash
    from banker.banks b join banker.games g on g.id = b.game_id
    where g.status <> 'finished'
    order by g.created_at desc, b.created_at desc`;
  const candidates = rows.filter((r) => lower(r.name as string) === wanted);
  if (!candidates.length) {
    verifyPassword(password, DUMMY);
    return null;
  }
  for (const r of candidates) {
    if (verifyPassword(password, r.password_hash as string)) {
      return { bankId: r.id as string, gameId: r.game_id as string, name: r.name as string };
    }
  }
  return null;
}
