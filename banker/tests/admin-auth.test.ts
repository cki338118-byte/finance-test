import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { decodeJwt } from 'jose';
import {
  adminConfigured, adminCookie, checkAdminPassword, readAdminToken, signAdminSession, signSession, verifyAdminSession, verifySession,
} from '../src/server/auth';

const SECRET = 'unit-test-secret-unit-test-secret';
const saved = process.env.ADMIN_PASSWORD;
beforeEach(() => { process.env.ADMIN_PASSWORD = 'учитель-2026'; });
afterEach(() => { if (saved === undefined) delete process.env.ADMIN_PASSWORD; else process.env.ADMIN_PASSWORD = saved; });

describe('пароль администратора', () => {
  test('верный подходит; неверный, пустой, с лишним, очень длинный — нет, без исключений', () => {
    expect(adminConfigured()).toBe(true);
    expect(checkAdminPassword('учитель-2026')).toBe(true);
    expect(checkAdminPassword('учитель-2027')).toBe(false);
    expect(checkAdminPassword('учитель-2026 ')).toBe(false);
    expect(checkAdminPassword('')).toBe(false);
    expect(checkAdminPassword('я'.repeat(10_000))).toBe(false);
  });

  test('без переменной окружения или с коротким паролем вход выключен: подходит любой ввод — «нет»', () => {
    delete process.env.ADMIN_PASSWORD;
    expect(adminConfigured()).toBe(false);
    expect(checkAdminPassword('')).toBe(false);
    expect(checkAdminPassword('undefined')).toBe(false);
    process.env.ADMIN_PASSWORD = 'коротко'; // 7 знаков
    expect(adminConfigured()).toBe(false);
    expect(checkAdminPassword('коротко')).toBe(false);
    process.env.ADMIN_PASSWORD = 'короткий'; // ровно 8 знаков — уже можно
    expect(adminConfigured()).toBe(true);
  });
});

describe('сессия администратора', () => {
  test('круг; чужой секрет, подделка, просрочка и мусор не проходят', async () => {
    const t = await signAdminSession(SECRET);
    expect(await verifyAdminSession(t, SECRET)).toBe(true);
    expect(await verifyAdminSession(t, SECRET + 'x')).toBe(false);
    expect(await verifyAdminSession(t.slice(0, -3) + (t.endsWith('aaa') ? 'bbb' : 'aaa'), SECRET)).toBe(false);
    expect(await verifyAdminSession(await signAdminSession(SECRET, -10), SECRET)).toBe(false);
    for (const junk of ['', 'abc', 'a.b.c', '{}']) expect(await verifyAdminSession(junk, SECRET)).toBe(false);
  });

  test('токены администратора и игрока не взаимозаменяемы', async () => {
    const admin = await signAdminSession(SECRET);
    const player = await signSession({ bankId: 'b1', gameId: 'g1' }, SECRET);
    expect(await verifySession(admin, SECRET)).toBeNull();
    expect(await verifyAdminSession(player, SECRET)).toBe(false);
  });

  test('cookie администратора: HttpOnly, SameSite=Lax, Secure по запросу; выход обнуляет; чтение из заголовка', async () => {
    const t = await signAdminSession(SECRET);
    const c = adminCookie(t, { secure: true });
    expect(c).toContain('banker_admin=');
    expect(c).toContain('HttpOnly');
    expect(c).toContain('SameSite=Lax');
    expect(c).toContain('Secure');
    expect(adminCookie(t)).not.toContain('Secure');
    expect(adminCookie(null)).toContain('Max-Age=0');
    expect(readAdminToken(`a=1; banker_admin=${t}; b=2`)).toBe(t);
    expect(readAdminToken('banker_session=zzz')).toBeNull();
    expect(readAdminToken(null)).toBeNull();
  });
});

describe('сессия просмотра банка и номер сессии', () => {
  test('режим просмотра и номер сессии доходят до проверки; обычная сессия их не содержит', async () => {
    const plain = await signSession({ bankId: 'b1', gameId: 'g1' }, SECRET);
    expect(await verifySession(plain, SECRET)).toEqual({ bankId: 'b1', gameId: 'g1' });
    const viewer = await signSession({ bankId: 'b1', gameId: 'g1', viewer: true, epoch: 3 }, SECRET);
    expect(await verifySession(viewer, SECRET)).toEqual({ bankId: 'b1', gameId: 'g1', viewer: true, epoch: 3 });
    const withEpoch = await signSession({ bankId: 'b1', gameId: 'g1', epoch: 2 }, SECRET);
    expect(await verifySession(withEpoch, SECRET)).toEqual({ bankId: 'b1', gameId: 'g1', epoch: 2 });
  });

  test('сессия просмотра живёт не дольше двух часов, обычная — до двенадцати', async () => {
    const life = (t: string) => { const p = decodeJwt(t); return (p.exp as number) - (p.iat as number); };
    expect(life(await signSession({ bankId: 'b', gameId: 'g', viewer: true }, SECRET))).toBeLessThanOrEqual(2 * 3600);
    expect(life(await signSession({ bankId: 'b', gameId: 'g' }, SECRET))).toBe(12 * 3600);
  });
});
