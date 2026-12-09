import { describe, expect, test } from 'vitest';
import { hashPassword, hashPasswordAsync, readSessionToken, sessionCookie, signSession, verifyPassword, verifyPasswordAsync, verifySession } from '../src/server/auth';

const SECRET = 'unit-test-secret-unit-test-secret';

describe('пароли', () => {
  test('хэш не содержит пароль, два хэша одного пароля различаются', () => {
    const a = hashPassword('секретный пароль');
    const b = hashPassword('секретный пароль');
    expect(a).not.toContain('секретный');
    expect(a).not.toBe(b);
    expect(a.startsWith('scrypt$')).toBe(true);
  });

  test('верный пароль подходит, неверный, пустой и чужой — нет', () => {
    const h = hashPassword('альфа-123');
    expect(verifyPassword('альфа-123', h)).toBe(true);
    expect(verifyPassword('альфа-124', h)).toBe(false);
    expect(verifyPassword('', h)).toBe(false);
    expect(verifyPassword('альфа-123', hashPassword('другой'))).toBe(false);
  });

  test('повреждённый хэш не вызывает исключений', () => {
    for (const bad of ['', 'x', 'scrypt$', 'scrypt$aa$bb', 'md5$a$b', 'scrypt$zz$zz', 'scrypt$00$' + 'ab'.repeat(10)]) {
      expect(verifyPassword('любой', bad)).toBe(false);
    }
  });
  test('асинхронные версии (не держат сервер, пока считается scrypt) совместимы с синхронными в обе стороны', async () => {
    const a = await hashPasswordAsync('бета-777');
    expect(a.startsWith('scrypt$')).toBe(true);
    expect(a).not.toContain('бета');
    expect(verifyPassword('бета-777', a)).toBe(true);
    expect(await verifyPasswordAsync('бета-777', hashPassword('бета-777'))).toBe(true);
    expect(await verifyPasswordAsync('бета-778', a)).toBe(false);
    expect(await verifyPasswordAsync('', a)).toBe(false);
    for (const bad of ['', 'x', 'scrypt$', 'scrypt$aa$bb', 'md5$a$b', 'scrypt$zz$zz', 'scrypt$00$' + 'ab'.repeat(10)]) {
      expect(await verifyPasswordAsync('любой', bad)).toBe(false);
    }
    expect(await hashPasswordAsync('бета-777')).not.toBe(a); // соль своя у каждого хэша
  });
});

describe('сессии', () => {
  test('круг: подписали — получили те же данные', async () => {
    const t = await signSession({ bankId: 'b1', gameId: 'g1' }, SECRET);
    expect(await verifySession(t, SECRET)).toEqual({ bankId: 'b1', gameId: 'g1' });
  });

  test('подделанный, чужой, просроченный и мусорный токены не проходят', async () => {
    const t = await signSession({ bankId: 'b1', gameId: 'g1' }, SECRET);
    const tampered = t.slice(0, -3) + (t.endsWith('aaa') ? 'bbb' : 'aaa');
    expect(await verifySession(tampered, SECRET)).toBeNull();
    expect(await verifySession(t, SECRET + 'x')).toBeNull();
    expect(await verifySession(await signSession({ bankId: 'b1', gameId: 'g1' }, SECRET, -10), SECRET)).toBeNull();
    for (const junk of ['', 'abc', 'a.b.c', 'null', '{}']) expect(await verifySession(junk, SECRET)).toBeNull();
  });

  test('токен без нужных полей (чужой JWT с тем же секретом) отклоняется', async () => {
    const { SignJWT } = await import('jose');
    const t = await new SignJWT({ foo: 'bar' }).setProtectedHeader({ alg: 'HS256' }).setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    expect(await verifySession(t, SECRET)).toBeNull();
  });

  test('слишком короткий секрет — понятная ошибка при подписи', async () => {
    await expect(signSession({ bankId: 'b', gameId: 'g' }, 'short')).rejects.toThrow(/секрет/i);
  });
});

describe('cookie', () => {
  test('сессионная cookie: HttpOnly, SameSite=Lax, Path=/, срок жизни; Secure — только по запросу', () => {
    const c = sessionCookie('TOKEN');
    expect(c).toContain('banker_session=TOKEN');
    expect(c).toContain('HttpOnly');
    expect(c).toContain('SameSite=Lax');
    expect(c).toContain('Path=/');
    expect(c).toMatch(/Max-Age=\d+/);
    expect(c).not.toContain('Secure');
    expect(sessionCookie('TOKEN', { secure: true })).toContain('Secure');
  });

  test('удаление: пустое значение и Max-Age=0', () => {
    const c = sessionCookie(null);
    expect(c).toContain('banker_session=;');
    expect(c).toContain('Max-Age=0');
  });

  test('чтение токена из заголовка Cookie', () => {
    expect(readSessionToken('a=1; banker_session=XYZ; b=2')).toBe('XYZ');
    expect(readSessionToken('banker_session=A.B.C')).toBe('A.B.C');
    expect(readSessionToken('other=1')).toBeNull();
    expect(readSessionToken(null)).toBeNull();
    expect(readSessionToken('banker_session=')).toBeNull();
  });
});
