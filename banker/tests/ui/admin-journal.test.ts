import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { D } from '../../src/engine/money';
import { updateSettings } from '../../src/server/admin';
import { hashPassword } from '../../src/server/auth';
import { addBank, closeDay, createGame, startGame, triggerEvent } from '../../src/server/service';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const ADMIN = 'teacher-pass-2026';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Page = any;
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

maybe('страница журнала и проверки баланса', () => {
  let app: App;
  let gameId: string;
  let ids: Record<string, string>;
  const problems: string[] = [];

  const open = async (opts?: { width?: number }): Promise<Page> => {
    const page = await app.newPage(opts);
    page.on('pageerror', (e: Error) => problems.push(`pageerror: ${e.message}`));
    page.on('console', (m: any) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`console: ${m.text()}`); });
    return page;
  };
  const journalPage = async (id = gameId, opts?: { width?: number }): Promise<Page> => {
    const page = await open(opts);
    expect((await page.request.post(`${app.url}/api/admin/login`, { data: { password: ADMIN } })).status()).toBe(200);
    await page.goto(`${app.url}/admin/games/${id}/journal`);
    await page.getByRole('tab', { name: 'Журнал', exact: true }).waitFor();
    return page;
  };
  const rows = (page: Page) => page.locator('[data-testid="journal-row"]');
  const waitRows = (page: Page) => page.locator('[data-testid="journal-row"], [data-testid="journal-empty"]').first().waitFor();
  const show = async (page: Page) => { await page.getByRole('button', { name: 'Показать', exact: true }).click(); await page.waitForTimeout(150); await waitRows(page); };
  const cell = (page: Page, col: string): Promise<string[]> => page.locator(`[data-testid="journal-row"] [data-col="${col}"]`).allInnerTexts();
  const total = async () => (await app.sql`select count(*)::int as n from banker.entries e join banker.banks b on b.id = e.bank_id where b.game_id = ${gameId}`)[0].n as number;
  const playerPage = async (team: string): Promise<Page> => {
    const page = await open();
    await page.goto(app.url);
    await page.fill('input[name="team"]', team);
    await page.fill('input[name="password"]', 'пароль');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/bank');
    return page;
  };
  const doIt = async (page: Page, input: unknown, key: string) => {
    const r = await page.request.post(`${app.url}/api/bank/commit`, { data: { input, idempotencyKey: key } });
    expect(r.status(), await r.text()).toBe(200);
  };

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_PASSWORD: ADMIN } });
    ({ gameId } = await createGame(app.sql, { name: 'Журнал', seed: 31 }));
    ids = {};
    for (const t of ['Альфа', 'Бета']) ids[t] = (await addBank(app.sql, gameId, { name: t, passwordHash: hashPassword('пароль') })).bankId;
    await startGame(app.sql, gameId);
    const alpha = await playerPage('Альфа');
    const beta = await playerPage('Бета');
    await doIt(alpha, { type: 'raise', instrument: 'deposit_corp', amount: '20000000000.00', termDays: 30 }, 'key-journal-ui-a1');
    await doIt(alpha, { type: 'loan', loanType: 'corporate', borrowerId: 'b02', amount: '10000000000.00', rate: '0.15', termDays: 30, collateral: 'none', paymentMode: 'at_maturity' }, 'key-journal-ui-a2');
    await doIt(beta, { type: 'raise', instrument: 'deposit_retail', amount: '5000000000.00', termDays: 30 }, 'key-journal-ui-b1');
    for (let d = 1; d <= 3; d++) await closeDay(app.sql, gameId); // три дня начислений: в журнале сотни записей
    await updateSettings(app.sql, gameId, { 'rates.repo': '16' }, 'admin');
    await triggerEvent(app.sql, gameId, { type: 'rate_hike', deltaRate: D('0.02') });
  }, 240_000);
  afterAll(async () => { await app?.stop(); });

  test('без входа адрес журнала ведёт на страницу входа; чужая игра — «Игра не найдена»', async () => {
    const anon = await open();
    await anon.goto(`${app.url}/admin/games/${gameId}/journal`);
    expect(new URL(anon.url()).pathname).toBe('/admin/login');
    const page = await open();
    await page.request.post(`${app.url}/api/admin/login`, { data: { password: ADMIN } });
    await page.goto(`${app.url}/admin/games/00000000-0000-4000-8000-000000000000/journal`);
    await page.getByText('Игра не найдена').waitFor();
  });

  test('игра без записей: «Записей нет», проверка баланса всё равно работает', async () => {
    const { gameId: bare } = await createGame(app.sql, { name: 'Пустая', seed: 32 });
    const page = await journalPage(bare);
    await page.locator('[data-testid="journal-empty"]').waitFor();
    expect(await page.locator('[data-testid="journal-empty"]').innerText()).toContain('Записей нет');
    expect(await page.getByRole('button', { name: 'Показать ещё' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Проверить баланс всех банков' }).click();
    await page.locator('[data-testid="balance-result"]').getByText('Всё сходится').waitFor();
  });

  test('таблица: день, банк, что произошло, сумма, деньги ±; новые записи сверху; навигация по разделам', async () => {
    const page = await journalPage();
    await waitRows(page);
    const heads = await page.locator('[data-testid="journal-table"] thead th').allInnerTexts();
    for (const h of ['День', 'Банк', 'Что произошло', 'Сумма', 'Деньги']) expect(heads.some((t: string) => t.includes(h)), h).toBe(true);
    const nav = page.getByRole('navigation', { name: 'Разделы игры' });
    expect(await nav.getByRole('link', { name: 'Журнал' }).getAttribute('aria-current')).toBe('page');
    const days = (await cell(page, 'day')).map((d: string) => Number(d.trim()));
    expect(days.length).toBe(50);
    expect(days[0]).toBeGreaterThanOrEqual(days.at(-1)!); // сверху — самые новые
    const money = await cell(page, 'cash');
    expect(money.every((m: string) => m === '—' || /^[+−]/.test(m.trim()))).toBe(true);
  });

  test('«Показать ещё» подгружает записи без повторов, пока они не кончатся', async () => {
    const page = await journalPage();
    await waitRows(page);
    const seen = new Set<string>();
    let guard = 0;
    for (;;) {
      const seqs: string[] = await rows(page).evaluateAll((els: Element[]) => els.map((e) => e.getAttribute('data-seq') ?? ''));
      expect(new Set(seqs).size, 'повторы записей').toBe(seqs.length);
      seqs.forEach((s) => seen.add(s));
      const more = page.getByRole('button', { name: 'Показать ещё' });
      if (!(await more.count())) break;
      const before = seqs.length;
      await more.click();
      await page.waitForFunction((n: number) => document.querySelectorAll('[data-testid="journal-row"]').length > n, before);
      expect(++guard).toBeLessThan(40);
    }
    expect(seen.size).toBe(await total());
  });

  test('фильтр банка: только записи выбранного банка; «Сбросить» возвращает все', async () => {
    const page = await journalPage();
    await waitRows(page);
    await page.locator('select[name="bankId"]').selectOption({ label: 'Бета' });
    await show(page);
    const banks = await cell(page, 'bank');
    expect(banks.length).toBeGreaterThan(5);
    expect(banks.every((b: string) => b.trim() === 'Бета')).toBe(true);
    await page.getByRole('button', { name: 'Сбросить' }).click();
    await waitRows(page);
    expect(new Set((await cell(page, 'bank')).map((b: string) => b.trim()))).toEqual(new Set(['Альфа', 'Бета']));
  });

  test('фильтр группы: «Операции игроков» без начислений; «Штрафы» — только штрафы или «Записей нет»', async () => {
    const page = await journalPage();
    await waitRows(page);
    await page.locator('select[name="group"]').selectOption({ label: 'Операции игроков' });
    await show(page);
    const labels: string[] = await page.locator('[data-testid="journal-row"] [data-col="what"]').allInnerTexts();
    expect(labels.length).toBeGreaterThan(2);
    expect(labels.join('\n')).toMatch(/Привлечён депозит|Привлечено/);
    expect(labels.join('\n')).not.toMatch(/Начисление процентов|Расходы на содержание/);
    await page.locator('select[name="group"]').selectOption({ label: 'Штрафы' });
    await show(page);
    if (await page.locator('[data-testid="journal-empty"]').count()) expect(await page.locator('[data-testid="journal-empty"]').innerText()).toContain('Записей нет');
    else for (const t of await page.locator('[data-testid="journal-row"] [data-col="what"]').allInnerTexts()) expect(t).toMatch(/Штраф/);
    await page.locator('select[name="group"]').selectOption({ label: 'Служебные' });
    await show(page);
    expect((await page.locator('[data-testid="journal-row"] [data-col="what"]').allInnerTexts()).join('\n')).toMatch(/Начисление процентов/);
  });

  test('дни «с … по …»: только записи за выбранные дни; перепутанные дни — ошибка у поля', async () => {
    const page = await journalPage();
    await waitRows(page);
    await page.locator('input[name="fromDay"]').fill('2');
    await page.locator('input[name="toDay"]').fill('2');
    await show(page);
    const days = (await cell(page, 'day')).map((d: string) => d.trim());
    expect(days.length).toBeGreaterThan(3);
    expect(new Set(days)).toEqual(new Set(['2']));
    await page.locator('input[name="fromDay"]').fill('5');
    await page.getByRole('button', { name: 'Показать', exact: true }).click();
    expect(await page.locator('[id="toDay-error"]').innerText()).toMatch(/не может быть позже/);
    await page.locator('input[name="fromDay"]').fill('abc');
    await page.getByRole('button', { name: 'Показать', exact: true }).click();
    expect(await page.locator('[id="fromDay-error"]').innerText()).toMatch(/целое число/);
  });

  test('поиск по описанию: без учёта регистра; ничего не найдено — «Записей нет»', async () => {
    const page = await journalPage();
    await waitRows(page);
    await page.locator('input[name="text"]').fill('депозит');
    await show(page);
    const lower: string[] = await page.locator('[data-testid="journal-row"] [data-col="what"]').allInnerTexts();
    expect(lower.length).toBeGreaterThan(0);
    expect(lower.every((t) => t.toLowerCase().includes('депозит'))).toBe(true);
    await page.locator('input[name="text"]').fill('ДЕПОЗИТ');
    await show(page);
    expect(await page.locator('[data-testid="journal-row"]').count()).toBe(lower.length);
    await page.locator('input[name="text"]').fill('нет-такого-слова');
    await show(page);
    await page.locator('[data-testid="journal-empty"]').waitFor();
  });

  test('сумма и деньги: привлечённый депозит «+20 млрд сумов», выданный кредит «−10 млрд сумов»', async () => {
    const page = await journalPage();
    await waitRows(page);
    await page.locator('select[name="bankId"]').selectOption({ label: 'Альфа' });
    await page.locator('select[name="group"]').selectOption({ label: 'Операции игроков' });
    await show(page);
    const dep = page.locator('[data-testid="journal-row"]', { hasText: 'Привлечён депозит предприятий' });
    expect((await dep.locator('[data-col="cash"]').innerText()).replace(/ /g, ' ')).toContain('+20 млрд сумов');
    const loan = page.locator('[data-testid="journal-row"]', { hasText: 'Выдан кредит' });
    expect((await loan.locator('[data-col="cash"]').innerText()).replace(/ /g, ' ')).toContain('−10 млрд сумов');
    expect((await loan.locator('[data-col="amount"]').innerText()).replace(/ /g, ' ')).toContain('10 млрд сумов');
  });

  test('«Проверить баланс всех банков»: «Всё сходится»; при расхождении названо, у какого банка', async () => {
    const page = await journalPage();
    await page.getByRole('button', { name: 'Проверить баланс всех банков' }).click();
    await page.locator('[data-testid="balance-result"]').getByText('Всё сходится').waitFor();
    // искусственное расхождение: сумма сделки не совпадает с проводками
    await app.sql`update banker.deals set principal = principal + 1000 where id = (select id from banker.deals where bank_id = ${ids['Альфа']} and kind = 'deposit_corp' and status = 'active' order by principal desc limit 1)`;
    await page.getByRole('button', { name: 'Проверить баланс всех банков' }).click();
    const bad = page.locator('[data-testid="balance-result"]', { hasText: 'не сход' });
    await bad.waitFor();
    expect(await bad.innerText()).toContain('«Альфа»');
    expect(await bad.innerText()).not.toContain('«Бета»');
    expect(await bad.innerText()).not.toContain('Всё сходится');
    await app.sql`update banker.deals set principal = principal - 1000 where id = (select id from banker.deals where bank_id = ${ids['Альфа']} and kind = 'deposit_corp' and status = 'active' order by principal desc limit 1)`;
    await page.getByRole('button', { name: 'Проверить баланс всех банков' }).click();
    await page.locator('[data-testid="balance-result"]', { hasText: 'Всё сходится' }).waitFor();
  });

  test('вкладка «Изменения настроек и события»: правка настроек и событие в одной ленте, новые сверху', async () => {
    const page = await journalPage();
    await page.getByRole('tab', { name: 'Изменения настроек и события', exact: true }).click();
    const feed = page.locator('[data-testid="feed-row"]');
    await feed.first().waitFor();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="feed-row"]').length >= 2);
    const texts: string[] = (await feed.allInnerTexts()).map((t: string) => t.replace(/ /g, ' '));
    expect(texts.some((t) => t.includes('РЕПО: ставка: 15% → 16%') && t.includes('Настройки'))).toBe(true);
    expect(texts.some((t) => t.includes('Ставки в экономике выросли на 2% годовых') && t.includes('Событие'))).toBe(true);
    expect(texts[0]).toContain('Ставки в экономике'); // событие позже правки настроек
    expect(texts.every((t) => /День \d/.test(t))).toBe(true);
  });

  test('в видимом тексте нет технических слов: accrual, open_, ACCRUED, fine_ и им подобных', async () => {
    const page = await journalPage();
    await waitRows(page);
    for (const tab of ['Журнал', 'Изменения настроек и события']) {
      await page.getByRole('tab', { name: tab, exact: true }).click();
      await page.waitForTimeout(200);
      const text: string = await page.locator('main').innerText();
      expect(text, tab).not.toMatch(/accrual|open_|ACCRUED|fine_|opex|_payment|repay_principal|undefined|NaN|\[object/i);
    }
  });

  test('телефон 375 px: страница без прокрутки вбок, таблица прокручивается внутри своей рамки', async () => {
    const page = await journalPage(gameId, { width: 375 });
    await waitRows(page);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    const scroll = await page.locator('[data-testid="journal-scroll"]').evaluate((el: HTMLElement) => ({ inner: el.scrollWidth, outer: el.clientWidth }));
    expect(scroll.inner).toBeGreaterThan(scroll.outer);
    await page.getByRole('tab', { name: 'Изменения настроек и события', exact: true }).click();
    await page.locator('[data-testid="feed-row"]').first().waitFor();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  test('в браузере не было ни одной необработанной ошибки', () => {
    expect(problems).toEqual([]);
  });
});
