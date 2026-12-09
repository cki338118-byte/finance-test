import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';
import type { Sql } from './db';

const COOKIE = 'banker_session';
const ADMIN_COOKIE = 'banker_admin';
const DEFAULT_TTL = 12 * 60 * 60;
const VIEWER_TTL = 2 * 60 * 60;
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

/** scrypt в пуле потоков Node: пока считается хэш (~40 мс), сервер обслуживает другие запросы. Параметры те же. */
function scryptAsync(plain: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(plain.normalize('NFC'), salt, KEYLEN, SCRYPT, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

/** То же, что hashPassword, но не останавливает сервер на время вычисления (вход и создание команд). */
export async function hashPasswordAsync(plain: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(plain, salt);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

/** То же, что verifyPassword (постоянное время, повреждённый хэш — «неверно»), но без остановки сервера. */
export async function verifyPasswordAsync(plain: string, stored: string): Promise<boolean> {
  try {
    const parts = stored.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt' || !/^[0-9a-f]+$/i.test(parts[1]) || !/^[0-9a-f]+$/i.test(parts[2])) return false;
    const salt = Buffer.from(parts[1], 'hex');
    const expected = Buffer.from(parts[2], 'hex');
    if (salt.length < 8 || expected.length !== KEYLEN) return false;
    const actual = await scryptAsync(plain, salt);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- сессии

/**
 * Данные сессии игрока. `viewer` — преподаватель смотрит банк только на чтение; `epoch` — номер сессии банка:
 * после смены пароля он растёт, и прежние входы перестают действовать (нет поля — значит 0).
 */
export interface Session { bankId: string; gameId: string; viewer?: boolean; epoch?: number }

function key(secret: string): Uint8Array {
  if (secret.length < 24) throw new Error('Секрет сессии (SESSION_SECRET) слишком короткий: нужна случайная строка не короче 24 символов');
  return new TextEncoder().encode(secret);
}

/** Подписанный токен сессии (JWT HS256). Сессия просмотра по умолчанию живёт два часа, обычная — двенадцать. */
export async function signSession(s: Session, secret: string, ttlSeconds = s.viewer ? VIEWER_TTL : DEFAULT_TTL): Promise<string> {
  return new SignJWT({ bid: s.bankId, gid: s.gameId, ...(s.viewer ? { vw: true } : {}), ...(s.epoch ? { ep: s.epoch } : {}) })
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
    return {
      bankId: payload.bid, gameId: payload.gid,
      ...(payload.vw === true ? { viewer: true } : {}),
      ...(typeof payload.ep === 'number' && payload.ep > 0 ? { epoch: payload.ep } : {}),
    };
  } catch {
    return null;
  }
}

/** Значение заголовка Set-Cookie: войти (token) или выйти (null). Secure включается только по запросу (https). */
export function sessionCookie(token: string | null, opts: { secure?: boolean; ttl?: number } = {}): string {
  const base = `${COOKIE}=${token ?? ''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? opts.ttl ?? DEFAULT_TTL : 0}`;
  return opts.secure ? `${base}; Secure` : base;
}

function readCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || null;
  }
  return null;
}

/**
 * Сессия действительна, если банк есть в этой игре и номер сессии совпадает с записанным у банка: после смены пароля
 * номер растёт, и все прежние входы перестают действовать (подпись у них при этом по-прежнему верна).
 */
export async function isSessionCurrent(sql: Sql, s: Session): Promise<boolean> {
  const rows = await sql`select session_epoch from banker.banks where id = ${s.bankId} and game_id = ${s.gameId}`;
  return rows.length === 1 && (rows[0].session_epoch as number) === (s.epoch ?? 0);
}

export const readSessionToken = (cookieHeader: string | null): string | null => readCookie(cookieHeader, COOKIE);

// ---------------------------------------------------------------- администратор

/** Пароль администратора берётся только из переменной ADMIN_PASSWORD; короче 8 знаков или не задан — вход выключен. */
export function adminConfigured(): boolean {
  const p = process.env.ADMIN_PASSWORD;
  return typeof p === 'string' && p.length >= 8;
}

/** Проверка пароля администратора за постоянное время (сравниваются хэши, поэтому длина ввода не важна). */
export function checkAdminPassword(plain: string): boolean {
  if (!adminConfigured()) return false;
  const digest = (v: string) => createHash('sha256').update(v.normalize('NFC')).digest();
  return timingSafeEqual(digest(plain), digest(process.env.ADMIN_PASSWORD as string));
}

/** Токен администратора: свой признак, без банка — токен игрока им не станет, и наоборот. */
export async function signAdminSession(secret: string, ttlSeconds = DEFAULT_TTL): Promise<string> {
  return new SignJWT({ adm: true })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + ttlSeconds)
    .sign(key(secret));
}

export async function verifyAdminSession(token: string, secret: string): Promise<boolean> {
  try {
    const { payload } = await jwtVerify(token, key(secret), { algorithms: ['HS256'] });
    return payload.adm === true && payload.bid === undefined;
  } catch {
    return false;
  }
}

export function adminCookie(token: string | null, opts: { secure?: boolean } = {}): string {
  const base = `${ADMIN_COOKIE}=${token ?? ''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? DEFAULT_TTL : 0}`;
  return opts.secure ? `${base}; Secure` : base;
}

export const readAdminToken = (cookieHeader: string | null): string | null => readCookie(cookieHeader, ADMIN_COOKIE);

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
): Promise<{ bankId: string; gameId: string; name: string; epoch: number } | null> {
  const lower = (s: string) => s.trim().toLocaleLowerCase('ru');
  const wanted = lower(team);
  if (!wanted || !password) {
    await verifyPasswordAsync(password, DUMMY);
    return null;
  }
  const rows = await sql`
    select b.id, b.game_id, b.name, b.password_hash, b.session_epoch
    from banker.banks b join banker.games g on g.id = b.game_id
    where g.status <> 'finished' and not b.is_bot
    order by g.created_at desc, b.created_at desc`;
  const candidates = rows.filter((r) => lower(r.name as string) === wanted);
  if (!candidates.length) {
    await verifyPasswordAsync(password, DUMMY);
    return null;
  }
  for (const r of candidates) {
    if (await verifyPasswordAsync(password, r.password_hash as string)) {
      return { bankId: r.id as string, gameId: r.game_id as string, name: r.name as string, epoch: r.session_epoch as number };
    }
  }
  return null;
}
