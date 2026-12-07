import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { hashPassword } from '../../src/server/auth';
import { addBank, createGame, startGame } from '../../src/server/service';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const ADMIN = 'teacher-pass-2026';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Page = any;
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

maybe('страница настроек игры', () => {
  let app: App;
  let gameId: string;
  const problems: string[] = [];

  const open = async (opts?: { width?: number }): Promise<Page> => {
    const page = await app.newPage(opts);
    page.on('pageerror', (e: Error) => problems.push(`pageerror: ${e.message}`));
    page.on('console', (m: any) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`console: ${m.text()}`); });
    return page;
  };
  const settingsPage = async (id = gameId, opts?: { width?: number }): Promise<Page> => {
    const page = await open(opts);
    expect((await page.request.post(`${app.url}/api/admin/login`, { data: { password: ADMIN } })).status()).toBe(200);
    await page.goto(`${app.url}/admin/games/${id}/settings`);
    await page.getByRole('tab', { name: 'Ставки' }).waitFor();
    return page;
  };
  const player = async (team = 'Альфа'): Promise<Page> => {
    const page = await open();
    await page.goto(app.url);
    await page.fill('input[name="team"]', team);
    await page.fill('input[name="password"]', 'пароль');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/bank');
    return page;
  };
  const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true }).click();
  const field = (page: Page, path: string) => page.locator(`[data-setting="${path}"]`);
  const input = (page: Page, path: string) => page.locator(`input[name="${path}"], select[name="${path}"]`);
  const save = (page: Page) => page.getByRole('button', { name: 'Сохранить изменения' }).click();
  const result = (page: Page) => page.locator('[data-testid="save-result"]');
  const logCount = async () => (await app.sql`select count(*)::int as n from banker.settings_log where game_id = ${gameId}`)[0].n as number;
  const config = async () => (await app.sql`select config from banker.games where id = ${gameId}`)[0].config;

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_PASSWORD: ADMIN } });
    ({ gameId } = await createGame(app.sql, { name: 'Настройки', seed: 11 }));
    await addBank(app.sql, gameId, { name: 'Альфа', passwordHash: hashPassword('пароль') });
    await startGame(app.sql, gameId);
  }, 180_000);
  afterAll(async () => { await app?.stop(); });

  test('без входа адрес настроек ведёт на страницу входа; чужая игра — «Игра не найдена»', async () => {
    const anon = await open();
    await anon.goto(`${app.url}/admin/games/${gameId}/settings`);
    expect(new URL(anon.url()).pathname).toBe('/admin/login');
    const page = await open();
    await page.request.post(`${app.url}/api/admin/login`, { data: { password: ADMIN } });
    await page.goto(`${app.url}/admin/games/00000000-0000-4000-8000-000000000000/settings`);
    await page.getByText('Игра не найдена').waitFor();
  });

  test('разделы вкладками; у параметра подпись, единица, значение по умолчанию и пояснение «Что это значит?»', async () => {
    const page = await settingsPage();
    for (const name of ['Ставки', 'Лимиты привлечения', 'Нормативы и штрафы', 'Кредиты и заёмщики', 'Регулятор', 'Пороги рисков', 'Заёмщики', 'Журнал изменений']) {
      expect(await page.getByRole('tab', { name, exact: true }).count(), name).toBe(1);
    }
    const repo = field(page, 'rates.repo');
    const text = await repo.innerText();
    expect(text).toContain('РЕПО: ставка');
    expect(text).toContain('По умолчанию: 15%');
    expect(text).not.toContain('изменено');
    expect(await input(page, 'rates.repo').inputValue()).toBe('15');
    expect(await page.locator('label', { hasText: 'РЕПО: ставка' }).count()).toBe(1);
    await repo.getByRole('button', { name: 'Что это значит?' }).click();
    expect(await repo.locator('[role="note"]').innerText()).toMatch(/РЕПО/);
    await repo.getByRole('button', { name: 'Что это значит?' }).click();
    expect(await repo.locator('[role="note"]').count()).toBe(0);
    // единицы по разделам
    await tab(page, 'Лимиты привлечения');
    expect(await field(page, 'limits.dailyRaise.deposit_retail').innerText()).toContain('млрд сумов');
    expect(await field(page, 'limits.terms.repo.min').innerText()).toMatch(/дн/);
    await tab(page, 'Нормативы и штрафы');
    expect(await input(page, 'norms.largeExposure.mode').evaluate((el: HTMLElement) => el.tagName)).toBe('SELECT');
    // у каждого поля ввода на каждой вкладке есть подпись
    for (const name of ['Ставки', 'Лимиты привлечения', 'Нормативы и штрафы', 'Кредиты и заёмщики', 'Регулятор', 'Пороги рисков', 'Заёмщики']) {
      await tab(page, name);
      const unnamed = await page.evaluate(() => [...document.querySelectorAll('[role="tabpanel"] input, [role="tabpanel"] select')]
        .filter((el) => !(el as HTMLInputElement).labels?.length && !el.getAttribute('aria-label')).map((el) => el.getAttribute('name')));
      expect(unnamed, name).toEqual([]);
    }
  });

  test('«РЕПО: ставка» 16,5 → «Сохранено»; в журнале «15% → 16,5%»; игрок видит новую ставку через опрос', async () => {
    const alpha = await player();
    await alpha.goto(`${app.url}/bank/raise`);
    await alpha.waitForSelector('[data-instrument="repo"]');
    expect(await alpha.locator('[data-instrument="repo"]').innerText()).toContain('Банк заплатит 15% годовых');

    const page = await settingsPage();
    const logs = await logCount();
    await input(page, 'rates.repo').fill('16,5');
    await save(page);
    await result(page).getByText(/Сохранено/).waitFor();
    expect(await field(page, 'rates.repo').innerText()).toContain('изменено');
    expect(await field(page, 'rates.repo').innerText()).toContain('По умолчанию: 15%');
    expect(await input(page, 'rates.repo').inputValue()).toBe('16,5');
    expect(await logCount()).toBe(logs + 1);
    expect(await config()).toEqual({ rates: { repo: '0.165' } });

    await tab(page, 'Журнал изменений');
    const entry = page.locator('[data-testid="log-entry"]').first();
    expect(await entry.innerText()).toContain('РЕПО: ставка: 15% → 16,5%');
    expect(await entry.innerText()).toMatch(/День 1/);
    expect(await entry.innerText()).toContain('преподаватель');

    await alpha.waitForFunction(() => document.querySelector('[data-instrument="repo"]')?.textContent?.includes('Банк заплатит 16,5% годовых'), undefined, { timeout: 25_000 });
  });

  test('неверные значения («abc», «100»): ошибка под полем, ничего не сохранено, остальные введённые значения остаются в форме', async () => {
    const page = await settingsPage();
    const logs = await logCount();
    const cfg = await config();
    await input(page, 'rates.fxDeposit').fill('abc');
    await input(page, 'rates.bondIssue').fill('100');
    await input(page, 'rates.interbankRef').fill('21'); // верное значение рядом с неверными
    await tab(page, 'Лимиты привлечения');
    await input(page, 'limits.dailyRaise.deposit_retail').fill('150');
    await save(page);
    await page.locator('[data-testid="save-result"][data-kind="error"]').waitFor();
    expect(await page.locator('[data-testid="save-result"]').innerText()).toMatch(/ничего не сохранено|Ничего не изменено/i);
    // страница сама переходит на вкладку с первой ошибкой, и ошибки стоят под полями
    expect(await field(page, 'rates.fxDeposit').locator('.error').innerText()).toMatch(/цифрами/);
    expect(await field(page, 'rates.bondIssue').locator('.error').innerText()).toMatch(/от 0[,.]?\d* до 99/);
    expect(await input(page, 'rates.fxDeposit').getAttribute('aria-invalid')).toBe('true');
    expect(await field(page, 'rates.interbankRef').locator('.error').count()).toBe(0);
    // введённое осталось на своих местах
    expect(await input(page, 'rates.fxDeposit').inputValue()).toBe('abc');
    expect(await input(page, 'rates.bondIssue').inputValue()).toBe('100');
    expect(await input(page, 'rates.interbankRef').inputValue()).toBe('21');
    await tab(page, 'Лимиты привлечения');
    expect(await input(page, 'limits.dailyRaise.deposit_retail').inputValue()).toBe('150');
    expect(await logCount()).toBe(logs);
    expect(await config()).toEqual(cfg);
    // после исправления неверных полей сохраняется всё одним пакетом
    await tab(page, 'Ставки');
    await input(page, 'rates.fxDeposit').fill('6');
    await input(page, 'rates.bondIssue').fill('19');
    const sent: string[] = [];
    page.on('request', (r: any) => { if (r.method() === 'PATCH' && r.url().endsWith('/settings')) sent.push(r.postData() ?? ''); });
    await save(page);
    await result(page).getByText(/Сохранено: 4/).waitFor();
    expect(sent).toHaveLength(1);
    // на сервер уходят только изменённые поля, а не весь каталог из ста параметров
    expect(Object.keys(JSON.parse(sent[0]).changes).sort()).toEqual(['limits.dailyRaise.deposit_retail', 'rates.bondIssue', 'rates.fxDeposit', 'rates.interbankRef']);
    expect(await logCount()).toBe(logs + 1);
    const [row] = await app.sql`select changes from banker.settings_log where game_id = ${gameId} order by id desc limit 1`;
    expect(row.changes.items).toHaveLength(4);
    await tab(page, 'Журнал изменений');
    const entry = page.locator('[data-testid="log-entry"]').first();
    expect(await page.locator('[data-testid="log-entry"]').count()).toBe(2);
    for (const part of ['Валютные депозиты: ставка', 'Облигации банка: ставка', 'Межбанк: опорная ставка', 'Дневной лимит: депозиты населения']) expect(await entry.innerText()).toContain(part);
  });

  test('«Вернуть к значению по умолчанию» у одного поля: значение и пометка возвращаются, в журнале запись', async () => {
    const page = await settingsPage();
    const logs = await logCount();
    expect(await field(page, 'rates.repo').innerText()).toContain('изменено');
    await field(page, 'rates.repo').getByRole('button', { name: 'Вернуть к значению по умолчанию' }).click();
    await result(page).getByText(/Сохранено/).waitFor();
    expect(await input(page, 'rates.repo').inputValue()).toBe('15');
    expect(await field(page, 'rates.repo').innerText()).not.toContain('изменено');
    expect(await field(page, 'rates.repo').getByRole('button', { name: 'Вернуть к значению по умолчанию' }).count()).toBe(0);
    expect(await logCount()).toBe(logs + 1);
    await tab(page, 'Журнал изменений');
    expect(await page.locator('[data-testid="log-entry"]').first().innerText()).toContain('РЕПО: ставка: 16,5% → 15%');
    expect((await config()).rates.repo).toBeUndefined();
  });

  test('нечего сохранять: кнопка неактивна, а «Отменить правки» возвращает введённое', async () => {
    const page = await settingsPage();
    const button = page.getByRole('button', { name: 'Сохранить изменения' });
    expect(await button.isDisabled()).toBe(true);
    await input(page, 'rates.govBase').fill('9');
    expect(await button.isDisabled()).toBe(false);
    expect(await page.locator('[data-testid="pending-count"]').innerText()).toContain('1');
    await page.getByRole('button', { name: 'Отменить правки' }).click();
    expect(await input(page, 'rates.govBase').inputValue()).not.toBe('9');
    expect(await button.isDisabled()).toBe(true);
  });

  test('режим «запрещено» у крупных кредитов: игрок получает отказ с текстом движка; возврат режима снимает запрет', async () => {
    const alpha = await player();
    const preview = async () => (await (await alpha.request.post(`${app.url}/api/bank/preview`, {
      data: { input: { type: 'loan', loanType: 'corporate', borrowerId: 'b02', amount: '100000000000.00', rate: '0.15', termDays: 30, collateral: 'none', paymentMode: 'at_maturity' } },
    })).json());
    const page = await settingsPage();
    await tab(page, 'Нормативы и штрафы');
    await input(page, 'norms.largeExposure.mode').selectOption('forbid');
    await save(page);
    await result(page).getByText(/Сохранено/).waitFor();
    const refused = await preview();
    expect(refused.ok).toBe(false);
    expect(refused.blockers[0].message).toContain('администратор запретил');
    await input(page, 'norms.largeExposure.mode').selectOption('allow');
    await save(page);
    await result(page).getByText(/Сохранено/).waitFor();
    const allowed = await preview();
    expect(JSON.stringify(allowed.blockers ?? [])).not.toContain('администратор запретил');
    await tab(page, 'Журнал изменений');
    expect(await page.locator('[data-testid="log-entry"]').first().innerText()).toMatch(/разрешено|allow/i);
  });

  test('заёмщики: рейтинг, спрос и максимальная ставка меняются, игрок видит это в «Выдать кредит»; ошибки — у строки заёмщика', async () => {
    const page = await settingsPage();
    await tab(page, 'Заёмщики');
    const card = page.locator('[data-borrower="b01"]');
    await card.waitFor();
    expect(await page.locator('[data-borrower]').count()).toBe(20);
    const name = (await app.sql`select name from banker.borrowers where game_id = ${gameId} and id = 'b01'`)[0].name as string;
    expect(await card.innerText()).toContain(name);
    const saveBtn = card.getByRole('button', { name: /Сохранить заёмщика/ });
    expect(await saveBtn.isDisabled()).toBe(true);

    await card.locator('input[name="demand-b01"]').fill('10001');
    await saveBtn.click();
    expect(await card.locator('.error').innerText()).toMatch(/от 0 до 10 000|10000/);
    await card.locator('input[name="demand-b01"]').fill('900');
    await card.locator('select[name="rating-b01"]').selectOption('C');
    await card.locator('input[name="maxRate-b01"]').fill('25');
    await saveBtn.click();
    await card.getByText('Сохранено').waitFor();
    const [b] = await app.sql`select rating, demand_limit::text as d, max_rate_base::text as r from banker.borrowers where game_id = ${gameId} and id = 'b01'`;
    expect(b.rating).toBe('C');
    expect(Number(b.d)).toBe(900e9);
    expect(Number(b.r)).toBeCloseTo(0.25, 8);

    const alpha = await player();
    const options = await (await alpha.request.get(`${app.url}/api/bank/loan-options`)).json();
    expect(options.borrowers.find((x: { id: string }) => x.id === 'b01')).toMatchObject({ rating: 'C', maxRate: '0.25' });
    await alpha.goto(`${app.url}/bank/lend`);
    await alpha.getByText(name).first().waitFor();
    expect(await alpha.locator('main').innerText()).toContain('рискованный');

    await tab(page, 'Журнал изменений');
    const text = await page.locator('[data-testid="log-entry"]').first().innerText();
    expect(text).toContain(`«${name}»: рейтинг: A → C`);
  });

  test('завершённая игра: поля недоступны, объяснение вместо кнопок', async () => {
    const { gameId: done } = await createGame(app.sql, { name: 'Старая игра', seed: 12 });
    await addBank(app.sql, done, { name: 'Омега', passwordHash: hashPassword('пароль') });
    await app.sql`update banker.games set status = 'finished' where id = ${done}`;
    const page = await settingsPage(done);
    await page.getByText('Игра завершена: настройки менять нельзя.').first().waitFor();
    expect(await input(page, 'rates.repo').isDisabled()).toBe(true);
    expect(await page.getByRole('button', { name: 'Сохранить изменения' }).isDisabled()).toBe(true);
  });

  test('телефон 375 px: страница без прокрутки вбок на всех вкладках', async () => {
    const page = await settingsPage(gameId, { width: 375 });
    for (const name of ['Ставки', 'Лимиты привлечения', 'Нормативы и штрафы', 'Кредиты и заёмщики', 'Регулятор', 'Пороги рисков', 'Заёмщики', 'Журнал изменений']) {
      await tab(page, name);
      expect(await overflow(page), name).toBeLessThanOrEqual(0);
    }
  });

  test('в браузере не было ни одной необработанной ошибки', () => {
    expect(problems).toEqual([]);
  });
});
