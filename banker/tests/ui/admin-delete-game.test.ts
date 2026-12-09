import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { hashPassword } from '../../src/server/auth';
import { addBank, createGame, startGame } from '../../src/server/service';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const ADMIN = 'teacher-pass-2026';

/* eslint-disable @typescript-eslint/no-explicit-any */
maybe('удаление игры со страницы игры', () => {
  let app: App;
  const problems: string[] = [];

  const open = async () => {
    const page = await app.newPage();
    page.on('pageerror', (e: Error) => problems.push(`pageerror: ${e.message}`));
    page.on('console', (m: any) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`console: ${m.text()}`); });
    await page.goto(`${app.url}/admin/login`);
    await page.fill('input[name="password"]', ADMIN);
    await page.click('button[type="submit"]');
    await page.waitForURL('**/admin');
    return page;
  };
  const seed = async (name: string) => {
    const { gameId } = await createGame(app.sql as any, { name });
    await addBank(app.sql as any, gameId, { name: 'Альфа', passwordHash: hashPassword('alpha-pass-1') });
    await startGame(app.sql as any, gameId);
    return gameId;
  };
  const exists = async (gameId: string) => (await app.sql`select count(*)::int as n from banker.games where id = ${gameId}`)[0].n === 1;

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_PASSWORD: ADMIN } });
  }, 180_000);
  afterAll(async () => { await app?.stop(); });

  test('«Отмена» и неверное название ничего не удаляют; кнопка удаления доступна только при точном названии', async () => {
    const gameId = await seed('Пробное занятие');
    const page = await open();
    await page.goto(`${app.url}/admin/games/${gameId}`);
    const card = page.locator('[data-testid="delete-game"]');
    await card.waitFor();
    expect(await card.innerText()).toContain('Удалить игру');

    await card.getByRole('button', { name: 'Удалить игру…' }).click();
    const dialog = page.getByRole('dialog');
    expect(await dialog.innerText()).toContain('Пробное занятие');
    const confirm = dialog.getByRole('button', { name: 'Удалить навсегда' });
    expect(await confirm.isDisabled()).toBe(true);
    await dialog.getByLabel('Название игры').fill('Другое занятие');
    expect(await confirm.isDisabled()).toBe(true);
    await dialog.getByRole('button', { name: 'Отмена' }).click();
    expect(await page.getByRole('dialog').count()).toBe(0);
    expect(await exists(gameId)).toBe(true);
    expect(problems).toEqual([]);
  });

  test('точное название → игра удалена, переход к списку игр, другая игра на месте', async () => {
    const keep = await seed('Остаётся');
    const gameId = await seed('Лишняя игра');
    const page = await open();
    await page.goto(`${app.url}/admin/games/${gameId}`);
    await page.locator('[data-testid="delete-game"]').getByRole('button', { name: 'Удалить игру…' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Название игры').fill('Лишняя игра');
    await dialog.getByRole('button', { name: 'Удалить навсегда' }).click();
    await page.waitForURL((u: URL) => u.pathname === '/admin');
    await page.getByText('Остаётся').first().waitFor();
    expect(await page.getByText('Лишняя игра').count()).toBe(0);
    expect(await exists(gameId)).toBe(false);
    expect(await exists(keep)).toBe(true);
    expect(problems).toEqual([]);
  });
});
