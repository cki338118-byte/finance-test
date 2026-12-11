import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { setGameOptions, updateSettings } from '../../src/server/admin';
import { hashPassword } from '../../src/server/auth';
import { addBank, createGame, startGame } from '../../src/server/service';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const ADMIN = 'teacher-pass-2026';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Page = any;
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const TYPES = ['mass_withdrawal', 'borrower_default', 'crisis', 'rate_hike', 'fx_change', 'big_depositor', 'early_repayment', 'inspection'];

maybe('страница событий', () => {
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
  const eventsPage = async (id = gameId, opts?: { width?: number }): Promise<Page> => {
    const page = await open(opts);
    expect((await page.request.post(`${app.url}/api/admin/login`, { data: { password: ADMIN } })).status()).toBe(200);
    await page.goto(`${app.url}/admin/games/${id}/events`);
    await page.locator('[data-event]').first().waitFor();
    return page;
  };
  const player = async (team: string): Promise<Page> => {
    const page = await open();
    await page.goto(app.url);
    await page.fill('input[name="team"]', team);
    await page.fill('input[name="password"]', 'пароль');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/bank');
    return page;
  };
  const card = (page: Page, type: string) => page.locator(`[data-event="${type}"]`);
  const dialog = (page: Page) => page.getByRole('dialog');
  const pick = (page: Page, type: string, bank: string) => card(page, type).getByRole('checkbox', { name: bank, exact: true }).check();
  const apply = async (page: Page, type: string) => {
    await card(page, type).getByRole('button', { name: 'Применить' }).click();
    await dialog(page).getByRole('button', { name: 'Применить', exact: true }).click();
    await card(page, type).locator('[data-testid="event-result"]').waitFor();
  };
  const eventCount = async (id = gameId) => (await app.sql`select count(*)::int as n from banker.events where game_id = ${id}`)[0].n as number;
  const newsOf = async (page: Page): Promise<string[]> => (await (await page.request.get(`${app.url}/api/bank/news`)).json()).items.map((n: { text: string }) => n.text);
  const deposits = async (bankId: string) => Number((await app.sql`select coalesce(sum(principal), 0)::text as s from banker.deals
    where bank_id = ${bankId} and status = 'active' and kind in ('deposit_retail', 'deposit_corp', 'current_account')`)[0].s);
  const dealStatuses = async (bankId: string, borrowerId: string) => (await app.sql`select distinct status from banker.deals
    where bank_id = ${bankId} and kind = 'loan' and counterparty_id = ${borrowerId} order by status`).map((r) => r.status as string);

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_PASSWORD: ADMIN } });
    ({ gameId } = await createGame(app.sql, { name: 'События', seed: 21 }));
    ids = {};
    for (const t of ['Альфа', 'Бета', 'Гамма']) ids[t] = (await addBank(app.sql, gameId, { name: t, passwordHash: hashPassword('пароль') })).bankId;
    await startGame(app.sql, gameId);
    await setGameOptions(app.sql, gameId, { autoInspection: false }); // чтобы штрафы появлялись только по действиям преподавателя
  }, 180_000);
  afterAll(async () => { await app?.stop(); });

  test('без входа адрес событий ведёт на страницу входа; чужая игра — «Игра не найдена»', async () => {
    const anon = await open();
    await anon.goto(`${app.url}/admin/games/${gameId}/events`);
    expect(new URL(anon.url()).pathname).toBe('/admin/login');
    const page = await open();
    await page.request.post(`${app.url}/api/admin/login`, { data: { password: ADMIN } });
    await page.goto(`${app.url}/admin/games/00000000-0000-4000-8000-000000000000/events`);
    await page.getByText('Игра не найдена').waitFor();
  });

  test('черновик: восемь карточек видны, но применить нельзя — подсказка «Начните игру»', async () => {
    const { gameId: draft } = await createGame(app.sql, { name: 'Черновик событий', seed: 22 });
    await addBank(app.sql, draft, { name: 'Омега', passwordHash: hashPassword('пароль') });
    const page = await eventsPage(draft);
    expect(await page.locator('[data-event]').count()).toBe(8);
    await page.getByText('Начните игру', { exact: false }).first().waitFor();
    for (const type of TYPES) expect(await card(page, type).getByRole('button', { name: 'Применить' }).isDisabled(), type).toBe(true);
    expect(await eventCount(draft)).toBe(0);
  });

  test('восемь карточек с простым описанием; навигация по разделам игры', async () => {
    const page = await eventsPage();
    expect(await page.locator('[data-event]').evaluateAll((els: Element[]) => els.map((e) => e.getAttribute('data-event')))).toEqual(TYPES);
    const titles: Record<string, string> = {
      mass_withdrawal: 'Массовое снятие вкладов', borrower_default: 'Дефолт заёмщика', crisis: 'Экономический кризис', rate_hike: 'Изменение ставок',
      fx_change: 'Изменение курса доллара', big_depositor: 'Крупный вкладчик', early_repayment: 'Досрочное погашение кредита', inspection: 'Проверка регулятора',
    };
    for (const [type, title] of Object.entries(titles)) {
      const text = await card(page, type).innerText();
      expect(text, type).toContain(title);
      expect(text.length, type).toBeGreaterThan(title.length + 40); // есть пояснение простыми словами
    }
    const nav = page.getByRole('navigation', { name: 'Разделы игры' });
    expect(await nav.getByRole('link', { name: 'События' }).getAttribute('aria-current')).toBe('page');
    expect(await nav.getByRole('link', { name: 'Настройки' }).count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Применить' }).first().isDisabled()).toBe(false);
    expect(await page.locator('label', { hasText: 'Доля вкладов' }).count()).toBe(1);
  });

  describe('применение событий', () => {
    let admin: Page;
    let alpha: Page;
    let beta: Page;
    beforeAll(async () => {
      admin = await eventsPage();
      alpha = await player('Альфа');
      beta = await player('Бета');
      await alpha.goto(`${app.url}/bank/raise`);
      await alpha.waitForSelector('[data-instrument]');
    });

    test('«Крупный вкладчик» для «Альфы»: у неё появляется карточка предложения, у «Беты» — нет', async () => {
      const c = card(admin, 'big_depositor');
      await c.locator('select[name="bankId"]').selectOption({ label: 'Альфа' });
      await c.locator('input[name="amountBn"]').fill('20');
      await c.locator('input[name="termDays"]').fill('30');
      await c.locator('input[name="ratePercent"]').fill('18');
      await c.getByRole('button', { name: 'Применить' }).click();
      expect(await dialog(admin).innerText()).toContain('Это изменит всех выбранных игроков');
      await dialog(admin).getByRole('button', { name: 'Применить', exact: true }).click();
      await c.locator('[data-testid="event-result"]').waitFor();
      expect(await c.locator('[data-testid="event-result"]').innerText()).toMatch(/Готово: игроки получили \d+ нов/);
      const offer = alpha.locator('[data-testid="offer"]');
      await offer.waitFor({ timeout: 25_000 }); // игрок видит предложение при очередном обновлении страницы
      expect(await offer.innerText()).toContain('Крупный вкладчик готов внести 20 млрд сумов на 30 дней под 18% годовых');
      await beta.goto(`${app.url}/bank/raise`);
      await beta.waitForSelector('[data-instrument]');
      expect(await beta.locator('[data-testid="offer"]').count()).toBe(0);
    });

    test('«Изменение ставок» +2: у обоих игроков появляется новость; подтверждение для всех игроков', async () => {
      const c = card(admin, 'rate_hike');
      await c.locator('input[name="deltaPercent"]').fill('2');
      await c.getByRole('button', { name: 'Применить' }).click();
      expect(await dialog(admin).innerText()).toContain('Это изменит всех игроков');
      await dialog(admin).getByRole('button', { name: 'Применить', exact: true }).click();
      await c.locator('[data-testid="event-result"]').waitFor();
      for (const p of [alpha, beta]) expect((await newsOf(p)).some((t) => t.includes('Ставки в экономике выросли на 2%'))).toBe(true);
    });

    test('«Изменение курса доллара»: в поле стоит текущий курс; новый курс виден игроку', async () => {
      const c = card(admin, 'fx_change');
      expect(await c.locator('input[name="newRate"]').inputValue()).toBe('12000');
      await c.locator('input[name="newRate"]').fill('12600');
      await apply(admin, 'fx_change');
      const view = await (await alpha.request.get(`${app.url}/api/bank/instruments`)).json();
      expect(view.fxRate).toBe('12600');
    });

    test('«Массовое снятие» 10% у «Беты»: её вклады уменьшились, у «Альфы» и «Гаммы» — без изменений', async () => {
      const before = { a: await deposits(ids['Альфа']), b: await deposits(ids['Бета']), g: await deposits(ids['Гамма']) };
      const c = card(admin, 'mass_withdrawal');
      await c.locator('input[name="share"]').fill('10');
      await pick(admin, 'mass_withdrawal', 'Бета');
      await apply(admin, 'mass_withdrawal');
      expect(await deposits(ids['Бета'])).toBeCloseTo(before.b * 0.9, -2);
      expect(await deposits(ids['Альфа'])).toBe(before.a);
      expect(await deposits(ids['Гамма'])).toBe(before.g);
      expect((await newsOf(beta)).some((t) => t.includes('Массовое снятие вкладов'))).toBe(true);
    });

    test('«Проверка регулятора» для «Альфы»: у банка с нарушением появляются запись и штраф, у остальных — нет', async () => {
      await updateSettings(app.sql, gameId, { 'norms.car.limit': '90' }, 'admin');
      await pick(admin, 'inspection', 'Альфа');
      await apply(admin, 'inspection');
      const rows = await app.sql`select bank_id, fine::text as fine from banker.violations where reason like 'Внеплановая проверка%'`;
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.bank_id === ids['Альфа'])).toBe(true);
      expect(rows.some((r) => Number(r.fine) > 0)).toBe(true);
      await updateSettings(app.sql, gameId, { 'norms.car.limit': '8' }, 'admin');
    });

    test('«Дефолт заёмщика»: кредиты заёмщика у банков становятся «defaulted»; «Досрочное погашение»: деньги возвращены только выбранному банку', async () => {
      const d = card(admin, 'borrower_default');
      await d.locator('select[name="borrowerId"]').selectOption('b01');
      await apply(admin, 'borrower_default');
      expect(await dealStatuses(ids['Альфа'], 'b01')).toEqual(['defaulted']);
      expect(await dealStatuses(ids['Бета'], 'b01')).toEqual(['defaulted']);

      // стартовые портфели банков разные: берём заёмщика, у которого действующие кредиты есть и у «Альфы», и у «Беты»
      const [common] = await app.sql`select counterparty_id as id from banker.deals where kind = 'loan' and status = 'active' and bank_id in ${app.sql([ids['Альфа'], ids['Бета']])}
        group by counterparty_id having count(distinct bank_id) = 2 order by counterparty_id limit 1`;
      const b2 = common.id as string;
      expect(await dealStatuses(ids['Альфа'], b2)).toEqual(['active']);
      expect(await dealStatuses(ids['Бета'], b2)).toEqual(['active']);
      const e = card(admin, 'early_repayment');
      await e.locator('select[name="borrowerId"]').selectOption(b2);
      // по умолчанию выбраны все банки: оставляем только «Альфу»
      await e.getByRole('checkbox', { name: 'Все банки', exact: true }).uncheck();
      await pick(admin, 'early_repayment', 'Альфа');
      await apply(admin, 'early_repayment');
      expect(await dealStatuses(ids['Альфа'], b2)).toEqual(['repaid']);
      expect(await dealStatuses(ids['Бета'], b2)).toEqual(['active']);
    });

    test('«Экономический кризис» силы 2: рынок помечен кризисом', async () => {
      const c = card(admin, 'crisis');
      await c.locator('select[name="severity"]').selectOption('2');
      await apply(admin, 'crisis');
      expect((await app.sql`select market from banker.games where id = ${gameId}`)[0].market.crisis).toBe(true);
    });

    test('список проведённых событий: все применённые, новые сверху, с описанием; случайные дефолты помечены «автоматически»', async () => {
      const rows = admin.locator('[data-testid="event-row"]');
      await rows.first().waitFor();
      await admin.waitForFunction((n: number) => document.querySelectorAll('[data-testid="event-row"]').length >= n, 8, { timeout: 15_000 });
      const texts: string[] = await rows.allInnerTexts();
      expect(texts[0]).toContain('Экономический кризис');
      const all = texts.join('\n');
      for (const part of [
        'Массовое снятие: 10% вкладов у банка «Бета»', 'Ставки в экономике выросли на 2% годовых', 'Курс доллара установлен на 12', 'Банку «Альфа» предложен вклад 20 млрд сумов',
        'досрочно вернул кредиты банку «Альфа»', 'Внеплановая проверка регулятора: банк «Альфа»', 'перестал платить по кредитам',
      ]) expect(all.replace(/ /g, ' '), part).toContain(part);
      expect(all).not.toContain('автоматически');
      await app.sql`insert into banker.events (game_id, day, type, params) values (${gameId}, 1, 'borrower_default', ${app.sql.json({ type: 'borrower_default', borrowerId: 'b03', auto: true })})`;
      await admin.locator('[data-testid="event-row"]', { hasText: 'автоматически' }).waitFor({ timeout: 15_000 });
      expect(await admin.locator('[data-testid="event-row"]', { hasText: 'автоматически' }).count()).toBe(1);
      await app.sql`delete from banker.events where game_id = ${gameId} and (params->>'auto') = 'true'`;
    });

    test('ошибки показаны у формы, событие не применяется: доля 0 / 101 / «abc», банки не выбраны, отмена в окне подтверждения', async () => {
      const before = await eventCount();
      const c = card(admin, 'mass_withdrawal');
      for (const value of ['0', '101', 'abc', '']) {
        await c.locator('input[name="share"]').fill(value);
        await c.getByRole('button', { name: 'Применить' }).click();
        expect(await c.locator('[id="mass_withdrawal-share-error"]').innerText(), value).toMatch(/от 1 до 100/);
        expect(await dialog(admin).count()).toBe(0);
      }
      await c.locator('input[name="share"]').fill('10');
      // «Бета» осталась отмеченной после прошлого теста: снимаем отметки
      await c.getByRole('checkbox', { name: 'Бета', exact: true }).uncheck();
      await c.getByRole('button', { name: 'Применить' }).click();
      expect(await c.locator('[id="mass_withdrawal-bankIds-error"]').innerText()).toContain('Выберите хотя бы один банк');
      expect(await c.locator('[id="mass_withdrawal-share-error"]').count()).toBe(0);

      const h = card(admin, 'rate_hike');
      for (const value of ['0', '11', '-11', 'много']) {
        await h.locator('input[name="deltaPercent"]').fill(value);
        await h.getByRole('button', { name: 'Применить' }).click();
        expect(await h.locator('[id="rate_hike-deltaPercent-error"]').innerText(), value).toMatch(/от −10 до 10/);
      }
      const f = card(admin, 'fx_change');
      await f.locator('input[name="newRate"]').fill('-5');
      await f.getByRole('button', { name: 'Применить' }).click();
      expect(await f.locator('[id="fx_change-newRate-error"]').innerText()).toMatch(/от 1 000 до 1 000 000/);
      const b = card(admin, 'big_depositor');
      await b.locator('input[name="amountBn"]').fill('0');
      await b.locator('input[name="termDays"]').fill('6');
      await b.locator('input[name="expiresDay"]').fill('0');
      await b.getByRole('button', { name: 'Применить' }).click();
      expect(await b.locator('[id="big_depositor-amountBn-error"]').innerText()).toMatch(/больше нуля/);
      expect(await b.locator('[id="big_depositor-termDays-error"]').innerText()).toMatch(/от 7 до 60/);
      expect(await b.locator('[id="big_depositor-expiresDay-error"]').innerText()).toMatch(/не меньше текущего/);

      // «Отмена» в окне подтверждения ничего не применяет
      await h.locator('input[name="deltaPercent"]').fill('1');
      await h.getByRole('button', { name: 'Применить' }).click();
      await dialog(admin).getByRole('button', { name: 'Отмена' }).click();
      expect(await eventCount()).toBe(before);
    });

    test('сообщение сервера показывается в карточке события, а не «ошибкой сервера»', async () => {
      const refuse = (route: any) => (route.request().method() === 'POST'
        ? route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'game_state', message: 'Игра завершена: события больше недоступны.' } }) })
        : route.continue());
      await admin.route('**/api/admin/games/*/events', refuse);
      const before = await eventCount();
      const h = card(admin, 'rate_hike');
      await h.locator('input[name="deltaPercent"]').fill('1');
      await h.getByRole('button', { name: 'Применить' }).click();
      await dialog(admin).getByRole('button', { name: 'Применить', exact: true }).click();
      const alert = h.locator('.alert[role="alert"]');
      await alert.waitFor();
      expect(await alert.innerText()).toContain('Игра завершена: события больше недоступны.');
      expect(await h.locator('[data-testid="event-result"]').count()).toBe(0);
      expect(await eventCount()).toBe(before);
      await admin.unroute('**/api/admin/games/*/events', refuse);
    });
  });

  test('телефон 375 px: все карточки без прокрутки вбок, форма крупного вкладчика целиком', async () => {
    const page = await eventsPage(gameId, { width: 375 });
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await card(page, 'big_depositor').scrollIntoViewIfNeeded();
    await card(page, 'big_depositor').getByRole('button', { name: 'Применить' }).click(); // банк не выбран: ошибка у поля, окна нет
    await card(page, 'big_depositor').locator('[id="big_depositor-bankId-error"]').waitFor();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await card(page, 'big_depositor').locator('select[name="bankId"]').selectOption({ label: 'Альфа' });
    await card(page, 'big_depositor').getByRole('button', { name: 'Применить' }).click();
    await dialog(page).waitFor();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  test('в браузере не было ни одной необработанной ошибки', () => {
    expect(problems).toEqual([]);
  });
});
