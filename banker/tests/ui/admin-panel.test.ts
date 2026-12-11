import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { setGameOptions, updateSettings } from '../../src/server/admin';
import { hashPassword } from '../../src/server/auth';
import { addBank, closeDay, createGame, startGame, triggerEvent } from '../../src/server/service';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const ADMIN = 'teacher-pass-2026';
const PLAYER = 'пароль';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Page = any;
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** Элементы, которые выступают за правый край экрана (кроме лежащих внутри рамок с собственной прокруткой): для понятного отчёта. */
const offenders = (page: Page) => page.evaluate(() => {
  const width = document.documentElement.clientWidth;
  const inScroller = (el: Element) => { for (let p = el.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll') return true; } return false; };
  return [...document.querySelectorAll('body *')].filter((el) => el.getBoundingClientRect().right > width + 1 && !inScroller(el)).slice(0, 8)
    .map((el) => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${String(el.className).slice(0, 40)} -> ${Math.round(el.getBoundingClientRect().right)}px`);
});

maybe('панель игры преподавателя', () => {
  let app: App;
  const problems: string[] = [];

  const open = async (opts?: { width?: number }): Promise<Page> => {
    const page = await app.newPage(opts);
    page.on('pageerror', (e: Error) => problems.push(`pageerror: ${e.message}`));
    page.on('console', (m: any) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`console: ${m.text()}`); });
    return page;
  };
  /** Игра с командами (пароль у всех «пароль»); `start` — сразу начать. */
  const seed = async (name: string, teams: string[], o: { start?: boolean; totalDays?: number } = {}) => {
    const { gameId } = await createGame(app.sql, { name, seed: 7, totalDays: o.totalDays });
    const ids: Record<string, string> = {};
    for (const t of teams) ids[t] = (await addBank(app.sql, gameId, { name: t, passwordHash: hashPassword(PLAYER) })).bankId;
    if (o.start) await startGame(app.sql, gameId);
    return { gameId, ids };
  };
  const panel = async (gameId: string, opts?: { width?: number }): Promise<Page> => {
    const page = await open(opts);
    expect((await page.request.post(`${app.url}/api/admin/login`, { data: { password: ADMIN } })).status()).toBe(200);
    await page.goto(`${app.url}/admin/games/${gameId}`);
    await page.locator('[data-testid="game-header"]').waitFor();
    return page;
  };
  const player = async (team: string): Promise<Page> => {
    const page = await open();
    await page.goto(app.url);
    await page.fill('input[name="team"]', team);
    await page.fill('input[name="password"]', PLAYER);
    await page.click('button[type="submit"]');
    await page.waitForURL('**/bank');
    await page.waitForFunction(() => document.querySelector('[data-testid="topbar"]')?.textContent?.includes('День'));
    return page;
  };
  const header = (page: Page) => page.locator('[data-testid="game-header"]');
  const waitHeader = (page: Page, text: string) => page.waitForFunction((t: string) => document.querySelector('[data-testid="game-header"]')?.textContent?.includes(t), text);
  const dayOf = async (gameId: string) => (await app.sql`select current_day from banker.games where id = ${gameId}`)[0].current_day as number;
  const statusOf = async (gameId: string) => (await app.sql`select status from banker.games where id = ${gameId}`)[0].status as string;
  const dialog = (page: Page) => page.getByRole('dialog');
  const names = async (page: Page) => page.locator('[data-testid="bank-row"] .bank-name').allInnerTexts();

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_PASSWORD: ADMIN } });
  }, 180_000);
  afterAll(async () => { await app?.stop(); });

  // ------------------------------------------------------------------ доступ и «нет такой игры»

  test('без входа адрес игры ведёт на страницу входа', async () => {
    const { gameId } = await seed('Закрытая', ['Альфа']);
    const page = await open();
    await page.goto(`${app.url}/admin/games/${gameId}`);
    expect(new URL(page.url()).pathname).toBe('/admin/login');
  });

  test('несуществующая и мусорная игра: понятное сообщение и ссылка на список, а не ошибка сервера', async () => {
    const page = await open();
    expect((await page.request.post(`${app.url}/api/admin/login`, { data: { password: ADMIN } })).status()).toBe(200);
    for (const id of ['00000000-0000-4000-8000-000000000000', 'abc']) {
      await page.goto(`${app.url}/admin/games/${id}`);
      await page.getByText('Игра не найдена').waitFor();
      expect(await page.getByRole('link', { name: 'Все игры' }).count()).toBeGreaterThan(0);
    }
  });

  // ------------------------------------------------------------------ ход игры: полный цикл

  describe('полный цикл игры из браузера', () => {
    let gameId: string;
    let admin: Page;
    let alpha: Page;

    beforeAll(async () => {
      ({ gameId } = await seed('Цикл', ['Альфа', 'Бета']));
      admin = await panel(gameId);
      alpha = await player('Альфа');
    });

    test('черновик: «Начать игру» спрашивает подтверждение; «Следующий день» ещё нет', async () => {
      expect(await header(admin).innerText()).toContain('Черновик');
      expect(await admin.getByRole('button', { name: 'Следующий день' }).count()).toBe(0);
      await admin.getByRole('button', { name: 'Начать игру' }).click();
      await dialog(admin).getByRole('button', { name: 'Отмена' }).click();
      expect(await statusOf(gameId)).toBe('draft');
      await admin.getByRole('button', { name: 'Начать игру' }).click();
      expect(await dialog(admin).innerText()).toContain('Начать игру?');
      await dialog(admin).getByRole('button', { name: 'Начать игру' }).click();
      await waitHeader(admin, 'Идёт');
      expect(await header(admin).innerText()).toContain('День 1 из 30');
      expect(await statusOf(gameId)).toBe('running');
    });

    test('«Следующий день»: окно «Закрыть день 1? Это нельзя отменить», «Отмена» ничего не закрывает, подтверждение закрывает один день', async () => {
      await admin.getByRole('button', { name: 'Следующий день' }).click();
      const d = dialog(admin);
      expect(await d.innerText()).toContain('Закрыть день 1?');
      expect(await d.innerText()).toContain('Это нельзя отменить');
      await d.getByRole('button', { name: 'Отмена' }).click();
      expect(await d.count()).toBe(0);
      expect(await dayOf(gameId)).toBe(1);
      await admin.keyboard.press('Tab'); // фокус вернулся на страницу, окно закрыто
      await admin.getByRole('button', { name: 'Следующий день' }).click();
      await dialog(admin).press('Escape'); // Esc тоже отменяет
      expect(await dayOf(gameId)).toBe(1);
      await admin.getByRole('button', { name: 'Следующий день' }).click();
      await dialog(admin).getByRole('button', { name: 'Закрыть день 1' }).click();
      await waitHeader(admin, 'День 2 из 30');
      expect(await dayOf(gameId)).toBe(2);
    });

    test('пауза: игрок видит «Игра на паузе»; «Продолжить» снимает её', async () => {
      await admin.getByRole('button', { name: 'Пауза' }).click();
      await waitHeader(admin, 'На паузе');
      await alpha.getByText('Игра на паузе').waitFor();
      await admin.getByRole('button', { name: 'Продолжить' }).click();
      await waitHeader(admin, 'Идёт');
      await alpha.waitForFunction(() => !document.body.innerText.includes('Игра на паузе'));
      expect(await statusOf(gameId)).toBe('running');
    });

    test('«Перейти к дню 5»: подтверждение, дни 2–4 закрыты, виден прогресс; неверные дни отвергаются у поля', async () => {
      const field = admin.locator('input[name="targetDay"]');
      for (const [value, message] of [['2', /позже текущего/], ['1', /позже текущего/], ['abc', /целое число/], ['40', /максимум к дню 31/], ['', /целое число/]] as const) {
        await field.fill(value);
        await admin.getByRole('button', { name: 'Перейти' }).click();
        expect(await admin.locator('#targetDay-error').innerText(), value).toMatch(message);
        expect(await dialog(admin).count()).toBe(0);
      }
      expect(await dayOf(gameId)).toBe(2);
      await field.fill('5');
      await admin.getByRole('button', { name: 'Перейти' }).click();
      expect(await dialog(admin).innerText()).toContain('Закрыть дни с 2 по 4');
      await dialog(admin).getByRole('button', { name: 'Перейти' }).click();
      await admin.locator('[data-testid="progress"]').getByText('Закрыто дней: 3 из 3').waitFor();
      await waitHeader(admin, 'День 5 из 30');
      expect(await dayOf(gameId)).toBe(5);
      expect((await app.sql`select count(*)::int as n from banker.day_closings where game_id = ${gameId}`)[0].n).toBe(4);
    });

    test('«Проверить баланс»: «Всё сходится»', async () => {
      await admin.getByRole('button', { name: 'Проверить баланс' }).click();
      await admin.locator('[data-testid="balance-result"]').getByText('Всё сходится').waitFor();
    });

    test('таймер занятия: 45 минут видны игроку в шапке; «Сбросить» убирает; неверные значения — ошибка у поля', async () => {
      const field = admin.locator('input[name="minutes"]');
      for (const value of ['0', '241', 'abc', '']) {
        await field.fill(value);
        await admin.getByRole('button', { name: 'Включить таймер' }).click();
        expect(await admin.locator('#minutes-error').innerText(), value).toMatch(/от 1 до 240/);
      }
      expect((await app.sql`select lesson_end from banker.games where id = ${gameId}`)[0].lesson_end).toBeNull();
      await field.fill('45');
      await admin.getByRole('button', { name: 'Включить таймер' }).click();
      await admin.getByText(/Занятие закончится в \d{2}:\d{2}/).waitFor();
      await alpha.waitForFunction(() => /Занятие: (44|45) мин/.test(document.querySelector('[data-testid="lesson-timer"]')?.textContent ?? ''));
      await admin.getByRole('button', { name: 'Сбросить' }).click();
      await admin.getByText('Таймер не включён').waitFor();
      await alpha.waitForFunction(() => !document.querySelector('[data-testid="lesson-timer"]'));
    });

    test('переключатель «Показывать рейтинг игрокам»: игрок теряет пункт меню «Рейтинг»; выбор сохраняется после перезагрузки', async () => {
      const sw = admin.getByRole('switch', { name: 'Показывать рейтинг игрокам' });
      expect(await sw.isChecked()).toBe(true);
      await sw.click();
      await admin.waitForFunction(() => !(document.querySelector('input[type="checkbox"][role="switch"][name="showRating"]') as HTMLInputElement)?.checked);
      await alpha.waitForFunction(() => ![...document.querySelectorAll('nav a')].some((a) => a.textContent === 'Рейтинг'));
      await admin.reload();
      await header(admin).waitFor();
      expect(await admin.getByRole('switch', { name: 'Показывать рейтинг игрокам' }).isChecked()).toBe(false);
      await admin.getByRole('switch', { name: 'Показывать рейтинг игрокам' }).click();
      await alpha.waitForFunction(() => [...document.querySelectorAll('nav a')].some((a) => a.textContent === 'Рейтинг'));
    });

    test('другие переключатели: пояснения видны, значения сохраняются в игре', async () => {
      for (const label of ['Случайные дефолты заёмщиков', 'Автоматические проверки регулятора']) expect(await admin.getByRole('switch', { name: label }).count(), label).toBe(1);
      expect(await admin.getByRole('switch', { name: 'Автоматические проверки регулятора' }).isChecked()).toBe(true);
      expect(await admin.getByRole('switch', { name: 'Случайные дефолты заёмщиков' }).isChecked()).toBe(false);
      await admin.getByRole('switch', { name: 'Случайные дефолты заёмщиков' }).click();
      await admin.waitForFunction(() => (document.querySelector('input[name="randomDefaults"]') as HTMLInputElement)?.checked === true);
      // переключатель меняется на экране сразу, ещё до ответа сервера, поэтому базу ждём, а не читаем один раз
      await expect.poll(async () => (await app.sql`select options from banker.games where id = ${gameId}`)[0].options.randomDefaults, { timeout: 15_000 }).toBe(true);
      expect(await admin.locator('main').innerText()).toMatch(/шанс обанкротиться/);
    });

    test('«Страхование вкладов населения»: выключено по умолчанию, пояснение видно, включение сохраняется в игре', async () => {
      const sw = admin.getByRole('switch', { name: 'Страхование вкладов населения' });
      expect(await sw.count()).toBe(1);
      expect(await sw.isChecked()).toBe(false);
      expect(await admin.locator('main').innerText()).toMatch(/застрахованы государством/);
      await sw.click();
      await admin.waitForFunction(() => (document.querySelector('input[name="depositInsurance"]') as HTMLInputElement)?.checked === true);
      await expect.poll(async () => (await app.sql`select options from banker.games where id = ${gameId}`)[0].options.depositInsurance, { timeout: 15_000 }).toBe(true);
      await sw.click();
      await expect.poll(async () => (await app.sql`select options from banker.games where id = ${gameId}`)[0].options.depositInsurance, { timeout: 15_000 }).toBe(false);
    });
  });

  // ------------------------------------------------------------------ защита от повторов

  test('двойной клик «Следующий день» и двойной клик подтверждения закрывают ровно один день', async () => {
    const { gameId } = await seed('Двойной клик', ['Альфа', 'Бета'], { start: true });
    const page = await panel(gameId);
    await page.getByRole('button', { name: 'Следующий день' }).dblclick();
    await dialog(page).waitFor();
    await dialog(page).getByRole('button', { name: 'Закрыть день 1' }).dblclick();
    await waitHeader(page, 'День 2 из 30');
    await page.waitForTimeout(500);
    expect(await dayOf(gameId)).toBe(2);
    expect((await app.sql`select count(*)::int as n from banker.day_closings where game_id = ${gameId}`)[0].n).toBe(1);
  });

  test('две вкладки закрывают один и тот же день: у второй сообщение «День уже закрыт», а не ошибка сервера', async () => {
    const { gameId } = await seed('Две вкладки', ['Альфа', 'Бета'], { start: true });
    const first = await panel(gameId);
    const second = await panel(gameId);
    for (const p of [first, second]) await p.getByRole('button', { name: 'Следующий день' }).click();
    await dialog(first).getByRole('button', { name: 'Закрыть день 1' }).click();
    await waitHeader(first, 'День 2 из 30');
    await dialog(second).getByRole('button', { name: 'Закрыть день 1' }).click();
    const alert = second.locator('.alert[role="alert"]'); // у самого Next.js есть пустая служебная область role="alert"
    await alert.waitFor();
    expect(await alert.innerText()).toContain('День уже закрыт');
    expect(await alert.innerText()).not.toMatch(/Что-то пошло не так|ошибка сервера/i);
    await waitHeader(second, 'День 2 из 30'); // данные обновились сами
    expect(await dayOf(gameId)).toBe(2);
  });

  // ------------------------------------------------------------------ таблица банков

  test('таблица банков: все колонки, светофор значком и словом, сортировка по клику на заголовок', async () => {
    const { gameId, ids } = await seed('Таблица', ['Альфа', 'Бета', 'Гамма'], { start: true });
    // штраф у «Беты» делает её прибыль ниже, чем у остальных
    await updateSettings(app.sql, gameId, { 'norms.car.limit': '90' }, 'admin');
    await triggerEvent(app.sql, gameId, { type: 'inspection', bankIds: [ids['Бета']] });
    const page = await panel(gameId);
    const table = page.locator('[data-testid="banks-table"]');
    await table.waitFor();
    await page.locator('[data-testid="bank-row"]').first().waitFor();
    const heads = await table.locator('thead th').allInnerTexts();
    for (const h of ['Банк', 'Состояние', 'Капитал', 'Прибыль за месяц', 'Прибыль всего', 'Вклады', 'Кредиты', 'Свободные деньги', 'Нарушения', 'Штрафы', 'Ближайший разрыв']) {
      expect(heads.some((t: string) => t.includes(h)), h).toBe(true);
    }
    expect(await names(page)).toEqual(['Альфа', 'Бета', 'Гамма']);
    const row = (n: string) => page.locator('[data-testid="bank-row"]', { hasText: n });
    expect(await row('Альфа').locator('[data-status]').first().getAttribute('data-status')).toBeTruthy();
    expect(await row('Бета').innerText()).toMatch(/Нарушения|[1-9]/);

    const sortBtn = (label: string) => table.locator('thead th').filter({ hasText: label }).getByRole('button');
    await sortBtn('Прибыль всего').click();
    expect((await names(page))[0]).toBe('Бета'); // по возрастанию: самая маленькая прибыль первой
    expect(await table.locator('thead th[aria-sort="ascending"]').count()).toBe(1);
    await sortBtn('Прибыль всего').click();
    expect((await names(page)).at(-1)).toBe('Бета');
    expect(await table.locator('thead th[aria-sort="descending"]').count()).toBe(1);
    await sortBtn('Банк').click();
    expect(await names(page)).toEqual(['Альфа', 'Бета', 'Гамма']);
    await sortBtn('Банк').click();
    expect(await names(page)).toEqual(['Гамма', 'Бета', 'Альфа']);
  });

  test('светофор красный со словом «нужно решение» у банка с кассовым разрывом; у остальных — «всё хорошо»', async () => {
    const { gameId, ids } = await seed('Светофор', ['Альфа', 'Бета', 'Гамма'], { start: true });
    await app.sql`insert into banker.cash_flows (bank_id, due_day, kind, direction, amount, memo)
      values (${ids['Гамма']}, 2, 'principal', 'out', 1000000000000000, 'Искусственный платёж для проверки')`;
    const page = await panel(gameId);
    await page.locator('[data-testid="bank-row"]').first().waitFor();
    const gamma = page.locator('[data-testid="bank-row"]', { hasText: 'Гамма' });
    expect(await gamma.locator('[data-status]').first().getAttribute('data-status')).toBe('red');
    expect(await gamma.innerText()).toContain('нужно решение');
    expect(await gamma.innerText()).toMatch(/2-го числа/);
    for (const n of ['Альфа', 'Бета']) {
      const r = page.locator('[data-testid="bank-row"]', { hasText: n });
      expect(await r.locator('[data-status]').first().getAttribute('data-status'), n).toBe('green');
      expect(await r.innerText()).toContain('всё хорошо');
    }
  });

  // ------------------------------------------------------------------ «Зайти в банк»

  test('«Зайти в банк»: экраны игрока с плашкой, операции недоступны, «Вернуться в панель» ведёт назад', async () => {
    const { gameId } = await seed('Просмотр', ['Альфа', 'Бета'], { start: true });
    const page = await panel(gameId);
    await page.locator('[data-testid="bank-row"]').first().waitFor();
    await page.locator('[data-testid="bank-row"]', { hasText: 'Альфа' }).getByRole('button', { name: /Зайти в банк/ }).click();
    await page.waitForURL('**/bank');
    const banner = page.locator('[data-testid="viewer-banner"]');
    await banner.waitFor();
    expect(await banner.innerText()).toContain('Вы смотрите банк «Альфа» как администратор. Операции недоступны.');
    await page.goto(`${app.url}/bank/raise`);
    await page.locator('[data-testid="viewer-banner"]').waitFor();
    await page.click('[data-instrument="deposit_corp"] button');
    await page.fill('#raise-form input[inputmode="decimal"]', '10');
    await page.locator('[data-testid="preview-headline"]').waitFor();
    await page.getByRole('button', { name: 'Подтвердить' }).click();
    await page.getByText(/операции недоступны/).first().waitFor();
    expect((await app.sql`select count(*)::int as n from banker.deals d join banker.banks b on b.id = d.bank_id where b.game_id = ${gameId} and d.kind = 'deposit_corp' and d.meta->>'opening' is null`)[0].n).toBe(0);

    await page.getByRole('button', { name: 'Вернуться в панель' }).click();
    await page.waitForURL(`**/admin/games/${gameId}`);
    await header(page).waitFor();
    // сессия просмотра закрыта: без неё /api/me отвечает «войдите»
    expect((await page.request.get(`${app.url}/api/me`)).status()).toBe(401);
  });

  // ------------------------------------------------------------------ пароли и команды

  // названия команд здесь уникальны во всём файле: вход ищет команду по названию среди всех игр, а у тестовых команд одинаковый пароль
  test('«Сменить пароль»: подтверждение, новый пароль показан один раз, старый не входит, прежняя сессия игрока закрыта', async () => {
    const { gameId } = await seed('Пароли', ['Альфа', 'Лямбда'], { start: true });
    const beta = await player('Лямбда');
    const page = await panel(gameId);
    await page.locator('[data-testid="bank-row"]').first().waitFor();
    await page.locator('[data-testid="bank-row"]', { hasText: 'Лямбда' }).getByRole('button', { name: /Сменить пароль/ }).click();
    expect(await dialog(page).innerText()).toContain('Сменить пароль команды «Лямбда»?');
    await dialog(page).getByRole('button', { name: 'Отмена' }).click();
    expect(await page.locator('[data-testid="passwords"]').count()).toBe(0);
    await page.locator('[data-testid="bank-row"]', { hasText: 'Лямбда' }).getByRole('button', { name: /Сменить пароль/ }).click();
    await dialog(page).getByRole('button', { name: 'Сменить пароль', exact: true }).click();
    const card = page.locator('[data-testid="passwords"]');
    await card.waitFor();
    const fresh = (await card.locator('code').innerText()).trim();
    expect(await card.innerText()).toContain('Лямбда');
    expect(await card.innerText()).toContain('показываются один раз');
    expect(fresh).not.toBe(PLAYER);

    const old = await open();
    await old.goto(app.url);
    await old.fill('input[name="team"]', 'Лямбда');
    await old.fill('input[name="password"]', PLAYER);
    await old.click('button[type="submit"]');
    await old.waitForSelector('form [role="alert"]');
    expect(await old.innerText('form [role="alert"]')).toContain('Неверное название команды или пароль.');
    const next = await open();
    await next.goto(app.url);
    await next.fill('input[name="team"]', 'Лямбда');
    await next.fill('input[name="password"]', fresh);
    await next.click('button[type="submit"]');
    await next.waitForURL('**/bank');
    await beta.waitForURL((u: URL) => u.pathname === '/'); // прежняя сессия закрыта: сайт вернул игрока на вход
    await beta.locator('input[name="password"]').waitFor(); // и показал форму входа, а не отправил обратно в банк (раньше страницы бесконечно перенаправляли друг друга)
    await beta.waitForTimeout(1500);
    expect(new URL(beta.url()).pathname).toBe('/');
    await page.reload();
    await header(page).waitFor();
    expect(await page.locator('[data-testid="passwords"]').count()).toBe(0); // после обновления нового пароля уже нет
  });

  test('черновик: добавить команду — пароль один раз, строка в таблице; повтор названия и пустое поле — ошибка у поля; после старта формы нет', async () => {
    const { gameId } = await seed('Новая команда', ['Альфа']);
    const page = await panel(gameId);
    await page.locator('[data-testid="bank-row"]').first().waitFor();
    const add = () => page.getByRole('button', { name: 'Добавить команду' }).click();
    await add();
    expect(await page.locator('#teamName-error').innerText()).toContain('Введите название команды');
    await page.fill('input[name="teamName"]', 'альфа');
    await add();
    expect(await page.locator('#teamName-error').innerText()).toMatch(/уже есть/);
    await page.fill('input[name="teamName"]', 'Я'.repeat(41));
    await add();
    expect(await page.locator('#teamName-error').innerText()).toContain('40 знаков');
    expect((await app.sql`select count(*)::int as n from banker.banks where game_id = ${gameId}`)[0].n).toBe(1);

    await page.fill('input[name="teamName"]', 'Омега');
    await add();
    const card = page.locator('[data-testid="passwords"]');
    await card.waitFor();
    const pass = (await card.locator('code').innerText()).trim();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="bank-row"]').length === 2);
    expect(await header(page).innerText()).toContain('2 команды');
    const login = await open();
    await login.goto(app.url);
    await login.fill('input[name="team"]', 'Омега');
    await login.fill('input[name="password"]', pass);
    await login.click('button[type="submit"]');
    await login.waitForURL('**/bank');

    await page.getByRole('button', { name: 'Начать игру' }).click();
    await dialog(page).getByRole('button', { name: 'Начать игру' }).click();
    await waitHeader(page, 'Идёт');
    expect(await page.locator('input[name="teamName"]').count()).toBe(0);
  });

  // ------------------------------------------------------------------ конец игры

  test('все дни пройдены: «Закрыть раунд» с подтверждением, итоговый рейтинг по прибыли, игра «Завершена»', async () => {
    const { gameId, ids } = await seed('Финал', ['Альфа', 'Бета', 'Гамма'], { start: true, totalDays: 5 });
    // автопроверки регулятора случайны (зависят от идентификаторов банков): без них порядок в рейтинге определяет только штраф Гаммы
    await setGameOptions(app.sql, gameId, { autoInspection: false });
    // штрафы в этом сценарии огромные (норматив 90%) и сбивают капитал ниже минимума: тест про места в рейтинге, поэтому минимум капитала выключен
    await updateSettings(app.sql, gameId, { 'norms.car.limit': '90', 'license.minCapital': '0' }, 'admin');
    await triggerEvent(app.sql, gameId, { type: 'inspection', bankIds: [ids['Гамма']] }); // штраф: Гамма — последняя
    for (let d = 1; d <= 5; d++) await closeDay(app.sql, gameId);
    const page = await panel(gameId);
    await page.getByText('Все 5 дней игры пройдены').waitFor();
    expect(await page.getByRole('button', { name: 'Следующий день' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Закрыть раунд' }).click();
    expect(await dialog(page).innerText()).toContain('Закрыть раунд?');
    await dialog(page).getByRole('button', { name: 'Отмена' }).click();
    expect(await statusOf(gameId)).toBe('paused');
    await page.getByRole('button', { name: 'Закрыть раунд' }).click();
    await dialog(page).getByRole('button', { name: 'Закрыть раунд' }).click();
    const ranking = page.locator('[data-testid="ranking"]');
    await ranking.waitFor();
    await waitHeader(page, 'Завершена');
    const rows = await ranking.locator('tbody tr').allInnerTexts();
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatch(/^1\b/);
    expect(rows[2]).toContain('Гамма');
    expect(rows[2]).toMatch(/^3\b/);
    expect(await statusOf(gameId)).toBe('finished');
    await page.reload(); // итог виден и после обновления страницы
    await page.locator('[data-testid="ranking"]').waitFor();
    expect(await page.getByRole('button', { name: 'Закрыть раунд' }).count()).toBe(0);
  });

  // ------------------------------------------------------------------ телефон

  test('25 команд на экране 375 px: таблица прокручивается внутри своей рамки, страница — нет', async () => {
    const teams = Array.from({ length: 25 }, (_, i) => `Команда ${String(i + 1).padStart(2, '0')}`);
    const { gameId } = await seed('Много команд', teams, { start: true });
    const page = await panel(gameId, { width: 375 });
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="bank-row"]').length === 25);
    expect(await overflow(page), JSON.stringify(await offenders(page))).toBeLessThanOrEqual(0);
    const scroll = await page.locator('[data-testid="banks-scroll"]').evaluate((el: HTMLElement) => ({ inner: el.scrollWidth, outer: el.clientWidth }));
    expect(scroll.inner).toBeGreaterThan(scroll.outer);
    await page.getByRole('button', { name: 'Следующий день' }).click();
    await dialog(page).waitFor();
    expect(await overflow(page), JSON.stringify(await offenders(page))).toBeLessThanOrEqual(0);
  });

  // Найдено при осмотре скриншотов: на телефоне название банка рвалось по буквам, плашка лицензии вытягивалась столбиком,
  // кнопки действий уезжали за край рамки прокрутки, а поле таймера сжималось до нескольких пикселей.
  test.each([{ width: 375 }, { width: 1280 }])('читаемость на экране $width px: название банка и плашка не рвутся, кнопки действий видны без прокрутки, поля ввода не схлопываются', async ({ width }) => {
    const { gameId, ids } = await seed(`Читаемость ${width}`, ['Альфа', 'Бета'], { start: true });
    await app.sql`update banker.banks set status = 'revoked' where id = ${ids['Альфа']}`;
    const page = await panel(gameId, { width });
    const row = page.locator('[data-testid="bank-row"]', { hasText: 'Альфа' });
    await row.waitFor();
    const nameBox = await row.locator('.bank-name').boundingBox();
    expect(nameBox.height, 'название банка уместилось в одну строку').toBeLessThan(34);
    const badgeBox = await row.locator('.badge', { hasText: 'Лицензия отозвана' }).first().boundingBox();
    expect(badgeBox.height, 'плашка лицензии — не столбик из букв').toBeLessThan(40);
    const frame = await page.locator('[data-testid="banks-scroll"]').boundingBox();
    for (const label of [/Зайти в банк/, /Сменить пароль/]) {
      const box = await row.getByRole('button', { name: label }).boundingBox();
      expect(box.x + box.width, `кнопка ${label} видна без прокрутки таблицы`).toBeLessThanOrEqual(frame.x + frame.width + 1);
      expect(box.x).toBeGreaterThanOrEqual(frame.x - 1);
    }
    expect((await page.locator('input[name="minutes"]').boundingBox()).width, 'поле таймера').toBeGreaterThanOrEqual(140);
    expect((await page.locator('input[name="targetDay"]').boundingBox()).width, 'поле «Перейти к дню»').toBeGreaterThanOrEqual(140);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    const { gameId: draft } = await seed(`Черновик ${width}`, ['Омега']);
    const d = await panel(draft, { width });
    expect((await d.locator('input[name="teamName"]').boundingBox()).width, 'поле названия команды').toBeGreaterThanOrEqual(140);
  });

  test('в браузере не было ни одной необработанной ошибки', () => {
    expect(problems).toEqual([]);
  });
});
