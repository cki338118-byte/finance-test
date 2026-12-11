import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { hashPassword } from '../../src/server/auth';
import { addBank, createGame, setPaused, startGame } from '../../src/server/service';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

maybe('вход и каркас страниц игрока', () => {
  let app: App;
  let gameId: string;
  let alphaId: string;

  const login = async (page: any, team: string, password: string) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    await page.goto(app.url);
    await page.fill('input[name="team"]', team);
    await page.fill('input[name="password"]', password);
    await page.click('button[type="submit"]');
  };
  const overflow = (page: any) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); // eslint-disable-line @typescript-eslint/no-explicit-any

  beforeAll(async () => {
    app = await startApp();
    ({ gameId } = await createGame(app.sql, { name: 'Занятие', seed: 3 }));
    alphaId = (await addBank(app.sql, gameId, { name: 'Альфа', passwordHash: hashPassword('пароль') })).bankId;
    await addBank(app.sql, gameId, { name: 'Бета', passwordHash: hashPassword('секрет') });
    await startGame(app.sql, gameId);
    await app.sql`update banker.games set lesson_end = now() + interval '45 minutes' where id = ${gameId}`;
  }, 180_000);
  afterAll(async () => { await app?.stop(); });

  test('неверный пароль: понятная ошибка на странице, перехода нет; поля подписаны', async () => {
    const page = await app.newPage();
    await login(page, 'Альфа', 'не тот');
    await page.waitForSelector('form [role="alert"]');
    expect(await page.innerText('form [role="alert"]')).toContain('Неверное название команды или пароль.');
    expect(new URL(page.url()).pathname).toBe('/');
    expect(await page.locator('label', { hasText: 'Название команды' }).count()).toBe(1);
    expect(await page.locator('label', { hasText: 'Пароль' }).count()).toBe(1);
    expect(await page.getAttribute('input[name="password"]', 'type')).toBe('password');
  });

  test('неизвестная команда и пустые поля тоже дают понятные сообщения', async () => {
    const page = await app.newPage();
    await login(page, 'Нет такой', 'пароль');
    await page.waitForSelector('form [role="alert"]');
    expect(await page.innerText('form [role="alert"]')).toContain('Неверное название команды или пароль.');
    await page.fill('input[name="team"]', '');
    await page.fill('input[name="password"]', '');
    await page.click('button[type="submit"]');
    expect(await page.innerText('form [role="alert"]')).toMatch(/Укажите название команды и пароль/);
  });

  test('верный пароль ведёт на /bank; шапка: команда, день, осталось дней, тема, новости, минуты занятия', async () => {
    const page = await app.newPage();
    await login(page, 'Альфа', 'пароль');
    await page.waitForURL('**/bank');
    const header = page.locator('header[data-testid="topbar"]');
    await header.waitFor();
    await page.waitForFunction(() => document.querySelector('[data-testid="topbar"]')?.textContent?.includes('День 1 из 30'));
    const text = await header.innerText();
    expect(text).toContain('Альфа');
    expect(text).toContain('День 1 из 30 · осталось 30 дней');
    expect(text).toMatch(/Занятие: (44|45) мин/);
    expect(await page.locator('[data-testid="theme-toggle"]').count()).toBe(1);
    expect(await page.getByRole('button', { name: /Новости/ }).count()).toBe(1);
    await page.click('[data-testid="theme-toggle"]');
    expect(await page.getAttribute('html', 'data-theme')).toBe('dark');
    // без конца занятия подпись не показывается
    await app.sql`update banker.games set lesson_end = null where id = ${gameId}`;
    await page.reload();
    await page.waitForFunction(() => document.querySelector('[data-testid="topbar"]')?.textContent?.includes('День 1 из 30'));
    expect(await header.innerText()).not.toContain('Занятие');
    await app.sql`update banker.games set lesson_end = now() + interval '45 minutes' where id = ${gameId}`;
  });

  test('каждая страница навигации открывается по клику и подсвечивает текущий раздел', async () => {
    const page = await app.newPage();
    await login(page, 'Альфа', 'пароль');
    await page.waitForURL('**/bank');
    const nav: [string, string][] = [
      ['Календарь денег', '/bank/calendar'], ['Риски', '/bank/risks'], ['Сколько я зарабатываю', '/bank/earnings'],
      ['Финансы', '/bank/finance'], ['Рейтинг', '/bank/rating'], ['Справка', '/bank/help'], ['Главная', '/bank'],
    ];
    for (const [name, path] of nav) {
      await page.getByRole('navigation').getByRole('link', { name, exact: true }).click();
      await page.waitForURL(`**${path}`);
      expect(new URL(page.url()).pathname).toBe(path);
      expect(await page.getByRole('navigation').getByRole('link', { name, exact: true }).getAttribute('aria-current')).toBe('page');
      expect(await page.locator('h1').count()).toBeGreaterThan(0);
    }
  });

  test('«Выйти» возвращает на вход, после этого /bank снова ведёт на вход', async () => {
    const page = await app.newPage();
    await login(page, 'Бета', 'секрет');
    await page.waitForURL('**/bank');
    await page.waitForFunction(() => document.querySelector('[data-testid="topbar"]')?.textContent?.includes('Бета'));
    await page.getByRole('button', { name: 'Выйти' }).click();
    await page.waitForURL((u: URL) => u.pathname === '/');
    await page.goto(`${app.url}/bank`);
    expect(new URL(page.url()).pathname).toBe('/');
    await page.goto(`${app.url}/bank/calendar`);
    expect(new URL(page.url()).pathname).toBe('/');
  });

  test('без входа /bank ведёт на страницу входа, а вошедшего со страницы входа отправляют в банк', async () => {
    const guest = await app.newPage();
    await guest.goto(`${app.url}/bank`);
    expect(new URL(guest.url()).pathname).toBe('/');
    const page = await app.newPage();
    await login(page, 'Альфа', 'пароль');
    await page.waitForURL('**/bank');
    await page.goto(app.url);
    expect(new URL(page.url()).pathname).toBe('/bank');
  });

  test('пауза и отзыв лицензии показаны на всех страницах понятным текстом', async () => {
    const page = await app.newPage();
    await login(page, 'Альфа', 'пароль');
    await page.waitForURL('**/bank');
    await setPaused(app.sql, gameId, true);
    try {
      await page.reload();
      await page.waitForSelector('text=Игра на паузе');
    } finally {
      await setPaused(app.sql, gameId, false);
    }
    await app.sql`update banker.banks set status = 'revoked' where id = ${alphaId}`;
    try {
      await page.goto(`${app.url}/bank/risks`);
      await page.waitForSelector('text=Лицензия банка отозвана');
    } finally {
      await app.sql`update banker.banks set status = 'active' where id = ${alphaId}`;
    }
  });

  test('новости: колокольчик показывает число непрочитанных, список открывается, прочитанное запоминается', async () => {
    const page = await app.newPage();
    await login(page, 'Альфа', 'пароль');
    await page.waitForURL('**/bank');
    await app.sql`insert into banker.news (game_id, bank_id, day, kind, text) values (${gameId}, ${alphaId}, 1, 'info', 'Ставки на рынке выросли на 2%.')`;
    await page.reload();
    const bell = page.getByRole('button', { name: /Новости/ });
    await page.waitForFunction(() => /1/.test(document.querySelector('[data-testid="news-count"]')?.textContent ?? ''));
    await bell.click();
    await page.waitForSelector('text=Ставки на рынке выросли на 2%.');
    await page.keyboard.press('Escape');
    await page.reload();
    await page.waitForFunction(() => document.querySelector('[data-testid="topbar"]')?.textContent?.includes('День 1 из 30'));
    expect(await page.locator('[data-testid="news-count"]').count()).toBe(0);
  });

  test('на ширине 375 px нет горизонтальной прокрутки, навигация открывается кнопкой «Меню»', async () => {
    const guest = await app.newPage({ width: 375, height: 700 });
    await guest.goto(app.url);
    expect(await overflow(guest)).toBeLessThanOrEqual(0);
    const page = await app.newPage({ width: 375, height: 700 });
    await login(page, 'Альфа', 'пароль');
    await page.waitForURL('**/bank');
    await page.waitForFunction(() => document.querySelector('[data-testid="topbar"]')?.textContent?.includes('День 1 из 30'));
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.getByRole('button', { name: 'Меню' }).click();
    await page.getByRole('link', { name: 'Календарь денег', exact: true }).click();
    await page.waitForURL('**/bank/calendar');
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });
});
