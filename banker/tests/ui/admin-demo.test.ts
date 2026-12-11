import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const ADMIN = 'teacher-pass-2026';
type Page = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

maybe('кнопка «Создать демо-игру»', () => {
  let app: App;
  const problems: string[] = [];
  const open = async (opts?: { width?: number }): Promise<Page> => {
    const page = await app.newPage(opts);
    page.on('pageerror', (e: Error) => problems.push(`pageerror: ${e.message}`));
    page.on('console', (m: any) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`console: ${m.text()}`); });
    expect((await page.request.post(`${app.url}/api/admin/login`, { data: { password: ADMIN } })).status()).toBe(200);
    await page.goto(`${app.url}/admin`);
    await page.getByRole('button', { name: 'Создать демо-игру' }).waitFor();
    return page;
  };
  const demoGames = async () => (await app.sql`select id, current_day, status from banker.games where name = 'Демо-игра'`);

  beforeAll(async () => { app = await startApp({ env: { ADMIN_PASSWORD: ADMIN } }); }, 180_000);
  afterAll(async () => { await app?.stop(); });

  test('на странице есть пояснение и кнопка; пока ничего не создано — игр нет', async () => {
    const page = await open();
    const card = page.locator('[data-testid="demo-card"]');
    expect(await card.innerText()).toMatch(/пять банков/i);
    expect(await card.innerText()).toMatch(/11 дней/);
    expect((await demoGames()).length).toBe(0);
  });

  test('нажатие создаёт игру: идёт «Создаём…», затем карточка паролей из пяти строк, описания стратегий и ссылка на игру', async () => {
    const page = await open();
    await page.getByRole('button', { name: 'Создать демо-игру' }).click();
    await page.getByText('Создаём демо-игру').waitFor();
    const passwords = page.locator('[data-testid="passwords"]');
    await passwords.waitFor({ timeout: 40_000 });
    const names = await passwords.locator('tbody tr td:first-child').allInnerTexts();
    expect(names.map((n: string) => n.trim())).toEqual(['Осторожный', 'Кредитный', 'Межбанковский', 'Рисковый', 'Сбалансированный']);
    expect(await passwords.locator('code').count()).toBe(5);
    const styles = page.locator('[data-testid="demo-styles"] li');
    expect(await styles.count()).toBe(5);
    expect(await styles.first().innerText()).toContain('Осторожный');
    expect(await styles.nth(3).innerText()).toMatch(/штраф/i);
    const row = page.locator('[data-testid="game-row"]', { hasText: 'Демо-игра' });
    await row.waitFor();
    const text = (await row.innerText()).replace(/ /g, ' ');
    expect(text).toContain('Идёт');
    expect(text).toContain('День 12 из 30');
    expect(text).toContain('5 команд');
    expect((await demoGames()).length).toBe(1);
  });

  test('по ссылке открывается панель: пять банков, день 12, у «Рискового» видны нарушения и штрафы', async () => {
    const page = await open();
    const [{ id }] = await demoGames();
    await page.goto(`${app.url}/admin/games/${id}`);
    await page.locator('[data-testid="bank-row"]').first().waitFor();
    expect(await page.locator('[data-testid="bank-row"]').count()).toBe(5);
    expect(await page.locator('[data-testid="game-header"]').innerText()).toContain('День 12 из 30');
    const fines = await page.locator('[data-testid="bank-row"]', { hasText: 'Рисковый' }).innerText();
    expect(fines).toMatch(/[1-9]/);
  });

  test('двойной щелчок создаёт одну игру, а не две', async () => {
    const page = await open();
    const before = (await demoGames()).length;
    await page.getByRole('button', { name: 'Создать демо-игру' }).dblclick();
    await page.locator('[data-testid="passwords"]').waitFor({ timeout: 40_000 });
    await page.waitForTimeout(500);
    expect((await demoGames()).length).toBe(before + 1);
  });

  test('сбой сервера показывается в карточке словами, повторное нажатие после него работает', async () => {
    const page = await open();
    const refuse = (route: any) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'server_error', message: 'Что-то пошло не так. Попробуйте ещё раз.' } }) });
    await page.route('**/api/admin/demo', refuse);
    await page.getByRole('button', { name: 'Создать демо-игру' }).click();
    const alert = page.locator('[data-testid="demo-card"] .alert[role="alert"]');
    await alert.waitFor();
    expect(await alert.innerText()).toContain('Что-то пошло не так');
    expect(await page.getByRole('button', { name: 'Создать демо-игру' }).isEnabled()).toBe(true);
    await page.unroute('**/api/admin/demo', refuse);
  });

  test('телефон 375 px: страница, карточка и пароли без прокрутки вбок', async () => {
    const page = await open({ width: 375 });
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.getByRole('button', { name: 'Создать демо-игру' }).click();
    await page.locator('[data-testid="passwords"]').waitFor({ timeout: 40_000 });
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  test('в браузере не было ни одной необработанной ошибки', () => { expect(problems).toEqual([]); });
});
