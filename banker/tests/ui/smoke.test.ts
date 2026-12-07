import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

maybe('каркас приложения', () => {
  let app: App;
  beforeAll(async () => { app = await startApp(); });
  afterAll(async () => { await app?.stop(); });

  test('главная отвечает, язык русский, заголовок про «Банкир»', async () => {
    const res = await fetch(app.url);
    expect(res.status).toBe(200);
    const page = await app.newPage();
    await page.goto(app.url);
    expect(await page.getAttribute('html', 'lang')).toBe('ru');
    expect(await page.title()).toContain('Банкир');
  });

  test('переключатель темы меняет тему и запоминает выбор', async () => {
    const page = await app.newPage();
    await page.goto(app.url);
    expect(await page.getAttribute('html', 'data-theme')).toBe('light');
    await page.click('[data-testid="theme-toggle"]');
    expect(await page.getAttribute('html', 'data-theme')).toBe('dark');
    await page.reload();
    expect(await page.getAttribute('html', 'data-theme')).toBe('dark');
    await page.click('[data-testid="theme-toggle"]');
    expect(await page.getAttribute('html', 'data-theme')).toBe('light');
  });

  test('без сохранённого выбора берётся тёмная тема системы', async () => {
    const page = await app.newPage({ dark: true });
    await page.goto(app.url);
    expect(await page.getAttribute('html', 'data-theme')).toBe('dark');
  });

  test('на узком экране нет горизонтальной прокрутки', async () => {
    const page = await app.newPage({ width: 375, height: 700 });
    await page.goto(app.url);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
