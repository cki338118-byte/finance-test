import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { hashPassword } from '../../src/server/auth';
import { addBank, createGame } from '../../src/server/service';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const ADMIN = 'teacher-pass-2026';

/* eslint-disable @typescript-eslint/no-explicit-any */
maybe('бот в панели преподавателя: добавление, значок, игра', () => {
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
  const draft = async (name: string) => {
    const { gameId } = await createGame(app.sql as any, { name });
    await addBank(app.sql as any, gameId, { name: 'Альфа', passwordHash: hashPassword('alpha-pass-1') });
    return gameId;
  };
  const dialog = (p: any) => p.getByRole('dialog');
  const botOps = async (gameId: string) => (await app.sql`select count(*)::int as n from banker.operations o join banker.banks b on b.id = o.bank_id where b.game_id = ${gameId} and b.is_bot`)[0].n as number;

  beforeAll(async () => { app = await startApp({ env: { ADMIN_PASSWORD: ADMIN } }); }, 180_000);
  afterAll(async () => { await app?.stop(); });

  test('карточка «Добавить бота»: три стиля с пояснениями, «Взвешенный» выбран по умолчанию; после добавления карточка пропадает, в таблице значок «Бот»', async () => {
    const gameId = await draft('Игра с ботом');
    const page = await open();
    await page.goto(`${app.url}/admin/games/${gameId}`);
    const card = page.locator('[data-testid="add-bot"]');
    await card.waitFor();
    const radios = card.getByRole('radio');
    expect(await radios.count()).toBe(3);
    for (const name of ['Осторожный', 'Взвешенный', 'Смелый']) expect(await card.getByRole('radio', { name: new RegExp(name) }).count()).toBe(1);
    expect(await card.getByRole('radio', { name: /Взвешенный/ }).isChecked()).toBe(true);
    expect(await card.innerText()).toMatch(/играет сам|без ИИ|правилам/);

    await card.getByRole('radio', { name: /Смелый/ }).check();
    await card.getByRole('button', { name: 'Добавить бота' }).click();
    await page.locator('[data-testid="add-bot"]').waitFor({ state: 'detached' });
    const rows = page.locator('[data-testid="bank-row"]');
    expect(await rows.count()).toBe(2);
    const botRow = rows.filter({ hasText: 'Смелый' });
    expect(await botRow.count()).toBe(1);
    expect(await botRow.innerText()).toMatch(/Бот/);
    expect(await botRow.getByRole('button', { name: /Сменить пароль/ }).count()).toBe(0);
    expect(await botRow.getByRole('button', { name: /Зайти в банк/ }).count()).toBe(1);
    const human = rows.filter({ hasText: 'Альфа' });
    expect(await human.getByRole('button', { name: /Сменить пароль/ }).count()).toBe(1);
    expect(await human.innerText()).not.toMatch(/Бот/);
    expect((await app.sql`select bot_style from banker.banks where game_id = ${gameId} and is_bot`)[0].bot_style).toBe('bold');
    expect(problems).toEqual([]);
  });

  test('игра с ботом из браузера: начать → закрыть день → бот провёл операции; в идущей игре карточки добавления нет', async () => {
    const gameId = await draft('Игра с ботом 2');
    const page = await open();
    await page.goto(`${app.url}/admin/games/${gameId}`);
    await page.locator('[data-testid="add-bot"]').getByRole('button', { name: 'Добавить бота' }).click();
    await page.locator('[data-testid="add-bot"]').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Начать игру' }).click();
    await dialog(page).getByRole('button', { name: 'Начать игру', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="game-header"]')?.textContent?.includes('Идёт'));
    expect(await page.locator('[data-testid="add-bot"]').count()).toBe(0);
    expect(await botOps(gameId)).toBe(0);
    await page.getByRole('button', { name: 'Следующий день' }).click();
    await dialog(page).getByRole('button', { name: 'Закрыть день 1', exact: true }).click();
    await page.getByText(/День 2 из 30/).first().waitFor();
    expect(await botOps(gameId)).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });
});
