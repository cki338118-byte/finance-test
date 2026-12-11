import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { checkDeployment } from '../../scripts/check-deploy';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const ADMIN = 'teacher-pass-2026';
const TSX = join(__dirname, '..', '..', 'node_modules', '.bin', 'tsx');
const SCRIPT = join(__dirname, '..', '..', 'scripts', 'check-deploy.ts');
const cli = async (args: string[], env: Record<string, string> = {}) => {
  try {
    const { stdout, stderr } = await promisify(execFile)(TSX, [SCRIPT, ...args], { env: { ...process.env, CHECK_ADMIN_PASSWORD: '', ...env }, timeout: 60_000 });
    return { code: 0, out: stdout + stderr };
  } catch (e) {
    const err = e as { code?: number; stdout?: string; stderr?: string };
    return { code: err.code ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
};

maybe('проверка развёрнутого сайта (npm run check:deploy)', () => {
  let app: App;
  let bare: App;
  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_PASSWORD: ADMIN } });
    bare = await startApp({ env: { ADMIN_PASSWORD: '' } });
  }, 240_000);
  afterAll(async () => { await app?.stop(); await bare?.stop(); });

  test('здоровый сайт без пароля: все строки «хорошо», вход администратора не проверяется', async () => {
    const r = await checkDeployment(app.url);
    expect(r.ok).toBe(true);
    expect(r.lines.length).toBeGreaterThanOrEqual(4);
    expect(r.lines.every((l) => l.ok)).toBe(true);
    expect(r.lines.map((l) => l.text).join('\n')).not.toMatch(/вход администратора работает/i);
  });

  test('с паролем администратора: проверяется и вход, и доступ к списку игр; пароль в результат не попадает', async () => {
    const r = await checkDeployment(app.url, { adminPassword: ADMIN });
    expect(r.ok).toBe(true);
    const text = r.lines.map((l) => l.text).join('\n');
    expect(text).toMatch(/Вход администратора работает/);
    expect(text).not.toContain(ADMIN);
  });

  test('неверный пароль: строка об этом, общий результат «нет», пароль не печатается', async () => {
    const r = await checkDeployment(app.url, { adminPassword: 'не-тот-пароль-123' });
    expect(r.ok).toBe(false);
    const bad = r.lines.filter((l) => !l.ok);
    expect(bad).toHaveLength(1);
    expect(bad[0].text).toMatch(/Вход администратора не удался/);
    expect(r.lines.map((l) => l.text).join('\n')).not.toContain('не-тот-пароль-123');
  });

  test('сайт без пароля администратора: проверка называет, чего не хватает, и подсказывает переменную', async () => {
    const r = await checkDeployment(bare.url);
    expect(r.ok).toBe(false);
    const text = r.lines.filter((l) => !l.ok).map((l) => l.text).join('\n');
    expect(text).toContain('ADMIN_PASSWORD');
  });

  test('адрес не отвечает или записан неверно — понятная строка вместо ошибки с трассой', async () => {
    const down = await checkDeployment('http://127.0.0.1:1');
    expect(down.ok).toBe(false);
    expect(down.lines[0].text).toMatch(/не отвечает/);
    for (const bad of ['', 'banker.example', 'ftp://example.com', 'это не адрес']) {
      const r = await checkDeployment(bad);
      expect(r.ok, bad).toBe(false);
      expect(r.lines[0].text, bad).toMatch(/Адрес сайта/);
    }
  });

  test('адрес с хвостовым слэшем и путём не ломает проверку', async () => {
    const r = await checkDeployment(`${app.url}/bank/?x=1`);
    expect(r.ok).toBe(true);
  });

  test('команда из консоли: успех — строки с ✓ и код 0; пароль берётся из переменной и не печатается; без адреса — подсказка и код 2; неверный сайт — код 1', async () => {
    const ok = await cli([app.url], { CHECK_ADMIN_PASSWORD: ADMIN });
    expect(ok.code).toBe(0);
    expect(ok.out).toMatch(/✓ Вход администратора работает/);
    expect(ok.out).toContain('сайт готов к занятию');
    expect(ok.out).not.toContain(ADMIN);
    const bad = await cli([app.url], { CHECK_ADMIN_PASSWORD: 'не-тот-пароль-123' });
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/✗ Вход администратора не удался/);
    expect(bad.out).not.toContain('не-тот-пароль-123');
    const none = await cli([]);
    expect(none.code).toBe(2);
    expect(none.out).toMatch(/Укажите адрес сайта/);
    expect((await cli(['http://127.0.0.1:1'])).code).toBe(1);
  });

  test('заглушка «плохого» сайта: панель открыта без входа и страница входа пустая — обе беды названы, общий результат «нет»', async () => {
    const stub: Server = createServer((req, res) => {
      const send = (status: number, body: string, type = 'text/html') => { res.writeHead(status, { 'content-type': type }); res.end(body); };
      if (req.url === '/api/health') return send(200, JSON.stringify({ ok: true, checks: { database: true, schema: true, sessionSecret: true, adminPassword: true } }), 'application/json');
      if (req.url === '/admin/login') return send(200, '<h1>Панель преподавателя</h1>');
      if (req.url === '/admin') return send(200, '<h1>Секретная панель</h1>'); // открыта без входа — ошибка защиты
      return send(200, '<h1>Что-то другое</h1>'); // на главной нет формы входа команды
    });
    await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
    try {
      const r = await checkDeployment(`http://127.0.0.1:${(stub.address() as AddressInfo).port}`);
      expect(r.ok).toBe(false);
      const bad = r.lines.filter((l) => !l.ok).map((l) => l.text);
      expect(bad).toHaveLength(2);
      expect(bad.join('\n')).toMatch(/Страница входа команды не открылась/);
      expect(bad.join('\n')).toMatch(/открыта без входа[^]*ошибка защиты/);
    } finally { await new Promise<void>((resolve) => stub.close(() => resolve())); }
  });
});
