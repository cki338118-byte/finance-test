import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { hashPassword } from '../../src/server/auth';
import { addBank, createGame, startGame } from '../../src/server/service';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

maybe('скрытый рейтинг', () => {
  let app: App;
  let gameId: string;
  beforeAll(async () => {
    app = await startApp();
    ({ gameId } = await createGame(app.sql, { name: 'Занятие', seed: 4 }));
    await addBank(app.sql, gameId, { name: 'Альфа', passwordHash: hashPassword('пароль') });
    await startGame(app.sql, gameId);
  }, 180_000);
  afterAll(async () => { await app?.stop(); });

  const open = async (path: string) => {
    const page = await app.newPage();
    await page.goto(app.url);
    await page.fill('input[name="team"]', 'Альфа');
    await page.fill('input[name="password"]', 'пароль');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/bank');
    await page.waitForFunction(() => document.querySelector('[data-testid="topbar"]')?.textContent?.includes('День 1 из 30'));
    if (path !== '/bank') await page.goto(`${app.url}${path}`);
    await page.getByRole('navigation').getByRole('link', { name: 'Главная', exact: true }).waitFor(); // меню загружено — только потом можно судить, чего в нём нет
    return page;
  };

  test('рейтинг включён: ссылка в меню есть, таблица показана', async () => {
    const page = await open('/bank/rating');
    expect(await page.getByRole('navigation').getByRole('link', { name: 'Рейтинг', exact: true }).count()).toBe(1);
    await page.waitForSelector('[data-rank-row]');
  });

  test('рейтинг скрыт: ссылки в меню нет, страница объясняет почему, таблицы нет', async () => {
    await app.sql`update banker.games set options = '{"showRating": false}'::jsonb where id = ${gameId}`;
    const page = await open('/bank');
    expect(await page.getByRole('navigation').getByRole('link', { name: 'Рейтинг', exact: true }).count()).toBe(0);
    await page.goto(`${app.url}/bank/rating`);
    await page.waitForSelector('text=Преподаватель скрыл рейтинг до конца игры.');
    expect(await page.locator('[data-rank-row]').count()).toBe(0);
    expect(await page.locator('main [role="alert"]').count()).toBe(0); // это не ошибка, а объяснение
  });
});
