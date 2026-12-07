import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BN } from '../../src/engine/money';
import { hashPassword, signAdminSession, signSession } from '../../src/server/auth';
import { closeRuntime } from '../../src/server/runtime';
import { addBank, createGame, startGame } from '../../src/server/service';
import { POST as login } from '../../src/app/api/login/route';
import { POST as adminLogin } from '../../src/app/api/admin/login/route';
import { POST as adminLogout } from '../../src/app/api/admin/logout/route';
import { GET as adminMe } from '../../src/app/api/admin/me/route';
import { GET as overview } from '../../src/app/api/bank/overview/route';
import { GET as calendar } from '../../src/app/api/bank/calendar/route';
import { GET as rating } from '../../src/app/api/rating/route';
import { POST as preview } from '../../src/app/api/bank/preview/route';
import { POST as commit } from '../../src/app/api/bank/commit/route';
import { POST as place } from '../../src/app/api/market/place/route';
import { POST as take } from '../../src/app/api/market/take/route';
import { POST as cancel } from '../../src/app/api/market/cancel/route';
import { POST as decline } from '../../src/app/api/bank/offers/decline/route';
import { closeDb, freshDb, TEST_DATABASE_URL, urlOf, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const SECRET = 'test-secret-test-secret-test-secret-1234';
const post = (path: string, body: unknown, cookie?: string) => new Request(`http://localhost${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: typeof body === 'string' ? body : JSON.stringify(body),
});
const get = (path: string, cookie?: string) => new Request(`http://localhost${path}`, { headers: cookie ? { cookie } : {} });
const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0];

maybe('вход администратора и режим просмотра', () => {
  let sql: Sql;
  let gameId: string;
  let bankId: string;
  let otherId: string;
  let playerCookie: string;

  const dealCount = async () => (await sql`select count(*)::int as n from banker.deals where bank_id = ${bankId}`)[0].n as number;

  beforeAll(async () => {
    sql = await freshDb();
    process.env.DATABASE_URL = urlOf(sql);
    process.env.SESSION_SECRET = SECRET;
    process.env.ADMIN_PASSWORD = 'учитель-2026';
    ({ gameId } = await createGame(sql, { name: 'Занятие', seed: 4 }));
    bankId = (await addBank(sql, gameId, { name: 'Альфа', passwordHash: hashPassword('пароль') })).bankId;
    otherId = (await addBank(sql, gameId, { name: 'Бета', passwordHash: hashPassword('пароль') })).bankId;
    await startGame(sql, gameId);
    playerCookie = cookieOf(await login(post('/api/login', { team: 'Альфа', password: 'пароль' })));
  }, 120_000);
  afterAll(async () => { delete process.env.ADMIN_PASSWORD; await closeRuntime(); await closeDb(sql); });

  describe('вход', () => {
    test('верный пароль — cookie администратора, и /api/admin/me отвечает 200', async () => {
      const res = await adminLogin(post('/api/admin/login', { password: 'учитель-2026' }));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      const setCookie = res.headers.get('set-cookie')!;
      expect(setCookie).toContain('banker_admin=');
      expect(setCookie).toContain('HttpOnly');
      expect((await adminMe(get('/api/admin/me', cookieOf(res)))).status).toBe(200);
    });

    test('неверный пароль — 401 «Неверный пароль», cookie не выдаётся; мусор — 400; длинный пароль — 401, огромный — 413, не 500', async () => {
      const bad = await adminLogin(post('/api/admin/login', { password: 'учитель-2027' }));
      expect(bad.status).toBe(401);
      expect((await bad.json()).error.message).toBe('Неверный пароль.');
      expect(bad.headers.get('set-cookie')).toBeNull();
      for (const payload of ['{{', '[]', 'null', {}, { password: 5 }, { password: 'учитель-2026', extra: 1 }]) {
        expect((await adminLogin(post('/api/admin/login', payload))).status, JSON.stringify(payload)).toBe(400);
      }
      expect((await adminLogin(post('/api/admin/login', { password: 'я'.repeat(300) }))).status).toBe(401);
      expect((await adminLogin(post('/api/admin/login', { password: 'я'.repeat(6000) }))).status).toBe(413); // слишком большое тело — отказ до проверки пароля
    });

    test('переменная ADMIN_PASSWORD не задана или короче 8 знаков — 503 с объяснением, даже при «верном» пароле', async () => {
      const saved = process.env.ADMIN_PASSWORD;
      try {
        delete process.env.ADMIN_PASSWORD;
        const res = await adminLogin(post('/api/admin/login', { password: 'учитель-2026' }));
        expect(res.status).toBe(503);
        expect((await res.json()).error.message).toContain('ADMIN_PASSWORD');
        process.env.ADMIN_PASSWORD = 'short';
        expect((await adminLogin(post('/api/admin/login', { password: 'short' }))).status).toBe(503);
      } finally { process.env.ADMIN_PASSWORD = saved; }
    });

    test('выход очищает cookie', async () => {
      const res = await adminLogout(post('/api/admin/logout', {}));
      expect(res.status).toBe(200);
      expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
    });
  });

  describe('кто может в админку', () => {
    test('без cookie, с cookie игрока, с cookie просмотра, с подделкой и с чужим секретом — 401', async () => {
      const viewer = `banker_session=${await signSession({ bankId, gameId, viewer: true }, SECRET)}`;
      const forged = `banker_admin=${(await signAdminSession(SECRET)).slice(0, -4)}abcd`;
      const foreign = `banker_admin=${await signAdminSession('another-secret-another-secret-123')}`;
      const playerAsAdmin = `banker_admin=${playerCookie.split('=')[1]}`;
      for (const cookie of [undefined, playerCookie, viewer, forged, foreign, playerAsAdmin, 'banker_admin=']) {
        const res = await adminMe(get('/api/admin/me', cookie));
        expect(res.status, String(cookie)).toBe(401);
        expect((await res.json()).error.message).toMatch(/[А-Яа-я]/);
      }
    });

    test('cookie администратора не открывает экраны игрока', async () => {
      const admin = `banker_admin=${await signAdminSession(SECRET)}`;
      expect((await overview(get('/api/bank/overview', admin))).status).toBe(401);
      expect((await commit(post('/api/bank/commit', {}, admin))).status).toBe(401);
    });
  });

  describe('режим просмотра банка (только чтение)', () => {
    let viewer: string;
    beforeAll(async () => { viewer = `banker_session=${await signSession({ bankId, gameId, viewer: true }, SECRET)}`; });

    test('читать можно: обзор, календарь, рейтинг, предпросмотр', async () => {
      expect((await overview(get('/api/bank/overview', viewer))).status).toBe(200);
      expect((await calendar(get('/api/bank/calendar', viewer))).status).toBe(200);
      expect((await rating(get('/api/rating', viewer))).status).toBe(200);
      const pv = await preview(post('/api/bank/preview', { input: { type: 'raise', instrument: 'deposit_corp', amount: BN(1).toFixed(2), termDays: 30 } }, viewer));
      expect(pv.status).toBe(200);
    });

    test('менять нельзя: подтверждение, заявки, принятие, снятие, отказ от предложения → 403, в базе ничего нового', async () => {
      const before = await dealCount();
      const input = { type: 'raise', instrument: 'deposit_corp', amount: BN(1).toFixed(2), termDays: 30 };
      const attempts: [string, Response][] = [
        ['commit', await commit(post('/api/bank/commit', { input, idempotencyKey: 'key-viewer-0001' }, viewer))],
        ['place', await place(post('/api/market/place', { side: 'offer', amount: BN(10).toFixed(2), rate: '0.16', termDays: 5, idempotencyKey: 'key-viewer-0002' }, viewer))],
        ['take', await take(post('/api/market/take', { orderId: 'x', amount: BN(1).toFixed(2), idempotencyKey: 'key-viewer-0003' }, viewer))],
        ['cancel', await cancel(post('/api/market/cancel', { orderId: 'x' }, viewer))],
        ['decline', await decline(post('/api/bank/offers/decline', { offerId: 'x' }, viewer))],
      ];
      for (const [name, res] of attempts) {
        expect(res.status, name).toBe(403);
        const body = await res.json();
        expect(body.error.code, name).toBe('viewer_readonly');
        expect(body.error.message, name).toBe('Вы смотрите банк как администратор: операции недоступны.');
      }
      expect(await dealCount()).toBe(before);
      expect((await sql`select count(*)::int as n from banker.operations where bank_id = ${bankId}`)[0].n).toBe(0);
      expect((await sql`select count(*)::int as n from banker.market_orders where game_id = ${gameId}`)[0].n).toBe(0);
    });
  });

  describe('номер сессии банка', () => {
    test('после смены номера прежняя cookie команды даёт 401, новый вход работает', async () => {
      const old = playerCookie;
      expect((await overview(get('/api/bank/overview', old))).status).toBe(200);
      await sql`update banker.banks set session_epoch = session_epoch + 1 where id = ${bankId}`;
      const res = await overview(get('/api/bank/overview', old));
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe('unauthorized');
      const fresh = cookieOf(await login(post('/api/login', { team: 'Альфа', password: 'пароль' })));
      expect((await overview(get('/api/bank/overview', fresh))).status).toBe(200);
      expect((await overview(get('/api/bank/overview', old))).status).toBe(401);
      // чужая команда не затронута
      const other = cookieOf(await login(post('/api/login', { team: 'Бета', password: 'пароль' })));
      expect((await overview(get('/api/bank/overview', other))).status).toBe(200);
      expect(otherId).toBeTruthy();
    });

    test('cookie, выданная до появления номера сессии (без поля), работает, пока номер равен нулю', async () => {
      const bank = (await sql`select id from banker.banks where id = ${otherId} and session_epoch = 0`)[0];
      expect(bank).toBeTruthy();
      const legacy = `banker_session=${await signSession({ bankId: otherId, gameId }, SECRET)}`;
      expect((await overview(get('/api/bank/overview', legacy))).status).toBe(200);
    });
  });
});
