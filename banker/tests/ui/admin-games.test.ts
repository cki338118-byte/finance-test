import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { hashPassword } from '../../src/server/auth';
import { addBank, createGame } from '../../src/server/service';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const ADMIN = 'teacher-pass-2026';

/* eslint-disable @typescript-eslint/no-explicit-any */
const overflow = (page: any) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

maybe('страницы администратора: вход, список игр, создание игры', () => {
  let app: App;
  const problems: string[] = [];

  /** Страница с подпиской на ошибки браузера: любая необработанная ошибка или сообщение console.error — провал теста. */
  const open = async (opts?: { width?: number; dark?: boolean }) => {
    const page = await app.newPage(opts);
    page.on('pageerror', (e: Error) => problems.push(`pageerror: ${e.message}`));
    page.on('console', (m: any) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`console: ${m.text()}`); });
    return page;
  };
  const signIn = async (page: any, password = ADMIN) => {
    await page.goto(`${app.url}/admin/login`);
    await page.fill('input[name="password"]', password);
    await page.click('button[type="submit"]');
  };
  const games = async () => (await app.sql`select name, status from banker.games order by created_at`).map((r) => `${r.name}:${r.status}`);

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_PASSWORD: ADMIN } });
  }, 180_000);
  afterAll(async () => { await app?.stop(); });

  test('вход: неверный пароль — понятная ошибка в форме, перехода нет; поле подписано и скрывает ввод', async () => {
    const page = await open();
    await signIn(page, 'не-тот-пароль');
    await page.waitForSelector('form [role="alert"]');
    expect(await page.innerText('form [role="alert"]')).toContain('Неверный пароль.');
    expect(new URL(page.url()).pathname).toBe('/admin/login');
    expect(await page.locator('label', { hasText: 'Пароль' }).count()).toBe(1);
    expect(await page.getAttribute('input[name="password"]', 'type')).toBe('password');
    expect(await page.title()).toMatch(/Панель преподавателя/);
  });

  test('вход: пустой пароль — подсказка без обращения к серверу', async () => {
    const page = await open();
    await page.goto(`${app.url}/admin/login`);
    await page.click('button[type="submit"]');
    expect(await page.innerText('form [role="alert"]')).toContain('Укажите пароль.');
  });

  test('без входа /admin ведёт на страницу входа', async () => {
    const page = await open();
    await page.goto(`${app.url}/admin`);
    expect(new URL(page.url()).pathname).toBe('/admin/login');
  });

  test('верный пароль → /admin: заголовок, «Игр пока нет», кнопка «Выйти» и тема', async () => {
    const page = await open();
    await signIn(page);
    await page.waitForURL('**/admin');
    expect(await page.innerText('[data-testid="admin-topbar"]')).toContain('Панель преподавателя');
    await page.getByText('Игр пока нет').waitFor();
    expect(await page.getByRole('button', { name: 'Выйти' }).count()).toBe(1);
    await page.click('[data-testid="theme-toggle"]');
    expect(await page.getAttribute('html', 'data-theme')).toBe('dark');
    // уже вошедшего со страницы входа сразу ведут в панель
    await page.goto(`${app.url}/admin/login`);
    expect(new URL(page.url()).pathname).toBe('/admin');
  });

  test('игрок (cookie команды) на /admin не проходит: его отправляют на вход администратора', async () => {
    const { gameId } = await createGame(app.sql, { name: 'Игра для игрока', seed: 2 });
    await addBank(app.sql, gameId, { name: 'Дельта', passwordHash: hashPassword('пароль-игрока') });
    const page = await open();
    await page.goto(app.url);
    await page.fill('input[name="team"]', 'Дельта');
    await page.fill('input[name="password"]', 'пароль-игрока');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/bank');
    await page.goto(`${app.url}/admin`);
    expect(new URL(page.url()).pathname).toBe('/admin/login');
    await app.sql`delete from banker.games where id = ${gameId}`;
  });

  test('создание игры с тремя командами: карточка паролей, после перезагрузки паролей нет, игра в списке — «Черновик»', async () => {
    const page = await open();
    await signIn(page);
    await page.waitForURL('**/admin');
    await page.fill('input[name="name"]', 'Занятие 5');
    await page.fill('textarea[name="teams"]', 'Альфа\n  Бета  \n\nГамма\n');
    await page.getByRole('button', { name: 'Создать игру' }).click();
    const card = page.locator('[data-testid="passwords"]');
    await card.waitFor();
    expect(await card.innerText()).toContain('Пароли показываются один раз');
    const rows = card.locator('tbody tr');
    expect(await rows.count()).toBe(3);
    const creds: { team: string; password: string }[] = [];
    for (let i = 0; i < 3; i++) creds.push({ team: (await rows.nth(i).locator('td').nth(0).innerText()).trim(), password: (await rows.nth(i).locator('code').innerText()).trim() });
    expect(creds.map((c) => c.team)).toEqual(['Альфа', 'Бета', 'Гамма']);
    for (const c of creds) expect(c.password).toMatch(/^\S{6,}$/);
    expect(new Set(creds.map((c) => c.password)).size).toBe(3);
    // пароли были показаны один раз: в базе только хэши
    const stored = await app.sql`select password_hash from banker.banks`;
    for (const r of stored) expect(creds.some((c) => String(r.password_hash).includes(c.password))).toBe(false);

    const row = page.locator('[data-testid="game-row"]', { hasText: 'Занятие 5' });
    await row.waitFor();
    const text = await row.innerText();
    expect(text).toContain('Черновик');
    expect(text).toContain('День 1 из 30');
    expect(text).toContain('3 команды');
    const href = await row.getByRole('link', { name: 'Открыть' }).getAttribute('href');
    expect(href).toMatch(/^\/admin\/games\/[0-9a-f-]{36}$/);

    await page.reload();
    await page.locator('[data-testid="game-row"]', { hasText: 'Занятие 5' }).waitFor();
    expect(await page.locator('[data-testid="passwords"]').count()).toBe(0);
    expect(await page.content()).not.toContain(creds[0].password);

    // пароль из карточки входит на странице игрока
    const player = await open();
    await player.goto(app.url);
    await player.fill('input[name="team"]', creds[1].team);
    await player.fill('input[name="password"]', creds[1].password);
    await player.click('button[type="submit"]');
    await player.waitForURL('**/bank');
    await player.getByText('Игра ещё не началась').waitFor();
  });

  test('«Скопировать всё» кладёт в буфер названия и пароли; «Печать» вызывает печать страницы', async () => {
    const page = await open();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.addInitScript(() => { (window as any).__printed = 0; window.print = () => { (window as any).__printed += 1; }; });
    await signIn(page);
    await page.waitForURL('**/admin');
    await page.fill('input[name="name"]', 'Занятие 6');
    await page.fill('textarea[name="teams"]', 'Омега\nСигма');
    await page.getByRole('button', { name: 'Создать игру' }).click();
    const card = page.locator('[data-testid="passwords"]');
    await card.waitFor();
    const pass = (await card.locator('code').first().innerText()).trim();
    await card.getByRole('button', { name: 'Скопировать всё' }).click();
    await card.getByText('Скопировано').waitFor();
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toContain('Омега');
    expect(clip).toContain('Сигма');
    expect(clip).toContain(pass);
    expect(clip.split('\n').filter((l: string) => l.trim()).length).toBeGreaterThanOrEqual(2);
    await card.getByRole('button', { name: 'Печать' }).click();
    expect(await page.evaluate(() => (window as any).__printed)).toBe(1);
  });

  test('ошибки формы показаны у поля, игра не создаётся: пусто, повтор названий, 41 команда, неверное число дней', async () => {
    const page = await open();
    await signIn(page);
    await page.waitForURL('**/admin');
    const before = await games();
    const submit = () => page.getByRole('button', { name: 'Создать игру' }).click();
    const err = (field: string) => page.locator(`#${field}-error`);

    await submit();
    expect(await err('name').innerText()).toContain('Введите название игры');
    expect(await err('teams').innerText()).toContain('Укажите хотя бы одну команду');
    expect(await page.getAttribute('input[name="name"]', 'aria-invalid')).toBe('true');
    expect(await page.getAttribute('input[name="name"]', 'aria-describedby')).toContain('name-error');

    await page.fill('input[name="name"]', 'Игра с ошибками');
    await page.fill('textarea[name="teams"]', 'Альфа\nальфа');
    await submit();
    expect(await err('teams').innerText()).toMatch(/повторя/);
    expect(await err('teams').innerText()).toContain('Альфа');
    expect(await page.locator('#name-error').count()).toBe(0);

    await page.fill('textarea[name="teams"]', Array.from({ length: 41 }, (_, i) => `Команда ${i + 1}`).join('\n'));
    await submit();
    expect(await err('teams').innerText()).toContain('не больше 40');
    expect(await page.inputValue('textarea[name="teams"]')).toContain('Команда 41'); // введённое не пропало

    await page.fill('textarea[name="teams"]', 'Альфа');
    await page.fill('input[name="totalDays"]', '4');
    await submit();
    expect(await err('totalDays').innerText()).toMatch(/от 5 до 120/);
    await page.fill('input[name="totalDays"]', 'abc');
    await submit();
    expect(await err('totalDays').innerText()).toMatch(/от 5 до 120/);

    await page.fill('textarea[name="teams"]', `${'Я'.repeat(41)}`);
    await page.fill('input[name="totalDays"]', '30');
    await submit();
    expect(await err('teams').innerText()).toContain('40 знаков');

    expect(await games()).toEqual(before);
  });

  test('«Выйти» возвращает на страницу входа; /admin снова закрыт', async () => {
    const page = await open();
    await signIn(page);
    await page.waitForURL('**/admin');
    await page.getByRole('button', { name: 'Выйти' }).click();
    await page.waitForURL('**/admin/login');
    await page.goto(`${app.url}/admin`);
    expect(new URL(page.url()).pathname).toBe('/admin/login');
  });

  test('сессия истекла во время работы: действие возвращает на вход, а не показывает «ошибку сервера»', async () => {
    const page = await open();
    // вход напрямую через API и обычная загрузка панели: без отложенного router.refresh(), который мог бы увидеть уже стёртые cookie
    expect((await page.request.post(`${app.url}/api/admin/login`, { data: { password: ADMIN } })).status()).toBe(200);
    await page.goto(`${app.url}/admin`);
    await page.getByText('Игр пока нет').or(page.locator('[data-testid="game-row"]').first()).waitFor();
    await page.fill('input[name="name"]', 'Игра без входа');
    await page.fill('textarea[name="teams"]', 'Альфа');
    await page.context().clearCookies();
    await page.getByRole('button', { name: 'Создать игру' }).click();
    await page.waitForURL('**/admin/login');
    expect((await games()).some((g) => g.startsWith('Игра без входа'))).toBe(false);
  });

  test('повторные неудачные входы блокируются понятным сообщением', async () => {
    const page = await open();
    await page.goto(`${app.url}/admin/login`);
    await page.evaluate(async () => {
      for (let i = 0; i < 12; i++) await fetch('/api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: `нет-${i}` }) });
    });
    await page.fill('input[name="password"]', ADMIN);
    await page.click('button[type="submit"]');
    await page.waitForSelector('form [role="alert"]');
    expect(await page.innerText('form [role="alert"]')).toMatch(/Слишком много попыток входа\. Подождите \d+ мин/);
    expect(new URL(page.url()).pathname).toBe('/admin/login');
    await app.sql`delete from banker.login_attempts`;
  });

  test('узкий экран 375 px: вход, список, форма и карточка паролей — без прокрутки вбок', async () => {
    const page = await open({ width: 375 });
    await page.goto(`${app.url}/admin/login`);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await signIn(page);
    await page.waitForURL('**/admin');
    await page.locator('[data-testid="game-row"]').first().waitFor();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.fill('input[name="name"]', 'Очень длинное название игры для проверки переноса строк на телефоне');
    await page.fill('textarea[name="teams"]', 'Команда с очень длинным названием\nБета');
    await page.getByRole('button', { name: 'Создать игру' }).click();
    await page.locator('[data-testid="passwords"]').waitFor();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  test('в браузере не было ни одной необработанной ошибки', () => {
    expect(problems).toEqual([]);
  });
});

maybe('вход администратора не настроен (нет ADMIN_PASSWORD)', () => {
  let app: App;
  beforeAll(async () => { app = await startApp({ env: { ADMIN_PASSWORD: '' } }); }, 180_000);
  afterAll(async () => { await app?.stop(); });

  test('страница входа заранее объясняет, что вход не настроен и что сделать; попытка входа даёт то же', async () => {
    const page = await app.newPage();
    await page.goto(`${app.url}/admin/login`);
    const notice = page.locator('[data-testid="not-configured"]');
    await notice.waitFor();
    expect(await notice.innerText()).toMatch(/не настроен/);
    expect(await notice.innerText()).toContain('ADMIN_PASSWORD');
    await page.fill('input[name="password"]', 'любой-пароль-123');
    await page.click('button[type="submit"]');
    await page.waitForSelector('form [role="alert"]');
    expect(await page.innerText('form [role="alert"]')).toMatch(/не настроен/);
    await page.goto(`${app.url}/admin`);
    expect(new URL(page.url()).pathname).toBe('/admin/login');
  });
});
