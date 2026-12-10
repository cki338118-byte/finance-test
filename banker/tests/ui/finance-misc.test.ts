import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import Decimal from 'decimal.js';
import { BN, D } from '../../src/engine/money';
import { formatSum } from '../../src/lib/format';
import { GLOSSARY } from '../../src/lib/glossary';
import { hashPassword } from '../../src/server/auth';
import { addBank, closeDay, commitOp, createGame, startGame } from '../../src/server/service';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
type Page = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const sum = (v: string) => formatSum(new Decimal(v));

maybe('финансы, история, рейтинг и «Как это считается»', () => {
  let app: App;
  let gameId: string;
  let alphaId: string;
  let betaId: string;
  let gammaId: string;

  const login = async (page: Page, team: string, path: string, ready: string) => {
    await page.goto(app.url);
    await page.fill('input[name="team"]', team);
    await page.fill('input[name="password"]', 'пароль');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/bank');
    await page.goto(`${app.url}${path}`);
    await page.waitForSelector(ready);
  };
  const json = async (page: Page, path: string) => JSON.parse(await (await page.request.get(`${app.url}${path}`)).text());
  const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true }).click();
  const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

  beforeAll(async () => {
    app = await startApp();
    ({ gameId } = await createGame(app.sql, { name: 'Занятие', seed: 11 }));
    alphaId = (await addBank(app.sql, gameId, { name: 'Альфа', passwordHash: hashPassword('пароль') })).bankId;
    betaId = (await addBank(app.sql, gameId, { name: 'Бета', passwordHash: hashPassword('пароль') })).bankId;
    gammaId = (await addBank(app.sql, gameId, { name: 'Гамма', passwordHash: hashPassword('пароль') })).bankId;
    await startGame(app.sql, gameId);
  }, 180_000);
  afterAll(async () => { await app?.stop(); });

  // ------------------------------------------------------------ «Финансы и риски»

  describe('финансы и риски', () => {
    test('семь вкладок; «Нормативы» — шесть строк со светофором, понятным значением и «Что это значит?»', async () => {
      const page = await app.newPage();
      await login(page, 'Альфа', '/bank/finance', '[role="tab"]');
      expect(await page.getByRole('tab').allInnerTexts()).toEqual(['Обязательства', 'Предстоящие платежи', 'Нормативы', 'Штрафы', 'Дебиторы и кредиторы', 'Кредитные риски', 'Разрывы']);
      await tab(page, 'Нормативы');
      const data = await json(page, '/api/bank/finance');
      expect(await page.locator('[data-norm]').count()).toBe(6);
      for (const n of data.norms) {
        const row = page.locator(`[data-norm="${n.key}"]`);
        const text = await row.innerText();
        expect(text, n.key).toContain(n.label);
        expect(text, n.key).toContain(n.valueText);
        expect(text, n.key).toMatch(/✓ всё хорошо|⚠ есть риск|✕ нужно решение/);
      }
      expect(await page.locator('[data-norm="car"]').innerText()).toContain('нужно не меньше 12%');
      await page.locator('[data-norm="car"]').getByRole('button', { name: /Что это значит/ }).click();
      expect(await page.locator('[data-norm="car"] [data-testid="help-panel"]').innerText()).toContain(GLOSSARY.car.text);
      const cash = await page.innerText('main');
      expect(cash).toContain(`Деньги: ${sum(data.cash)}`);
      expect(cash).toContain(`обязательный резерв: ${sum(data.reserveRequired)}`);
    });

    test('«Дебиторы и кредиторы»: две таблицы с итогами, суммы совпадают с данными сервера', async () => {
      const page = await app.newPage();
      await login(page, 'Альфа', '/bank/finance', '[role="tab"]');
      await tab(page, 'Дебиторы и кредиторы');
      const data = await json(page, '/api/bank/finance');
      const d = page.locator('[data-testid="debtors"]');
      const c = page.locator('[data-testid="creditors"]');
      await d.waitFor();
      expect(await d.locator('[data-party]').count()).toBe(data.parties.debtors.length);
      expect(await c.locator('[data-party]').count()).toBe(data.parties.creditors.length);
      expect(await d.innerText()).toMatch(/Дебиторы: кто должен нам/);
      expect(await c.innerText()).toMatch(/Кредиторы: кому должны мы/);
      for (const r of data.parties.debtors.slice(0, 3)) expect(await d.locator(`[data-party="${r.key}"]`).innerText()).toContain(r.name);
      for (const r of data.parties.creditors) expect(await c.locator(`[data-party="${r.key}"]`).innerText()).toContain(r.name);
      expect(await page.locator('[data-testid="parties-net"]').innerText()).toMatch(/Вам должны: .*вы должны: /);
      expect(await d.locator('[data-testid="debtors-total"]').innerText()).toMatch(/млрд|млн/);
    });

    test('«Обязательства», «Предстоящие платежи» и «Кредитные риски» показывают данные банка', async () => {
      const page = await app.newPage();
      await login(page, 'Альфа', '/bank/finance', '[role="tab"]');
      const data = await json(page, '/api/bank/finance');
      expect(await page.locator('[data-obligation]').count()).toBe(data.obligations.length);
      expect(await page.locator('[data-obligation]').first().innerText()).toMatch(/Депозит|Текущие счета/);
      await tab(page, 'Предстоящие платежи');
      expect(await page.locator('[data-payment]').count()).toBe(data.payments.length);
      expect(await page.locator('[data-payment]').first().innerText()).toMatch(/\d+-го числа/);
      await tab(page, 'Кредитные риски');
      expect(await page.locator('[data-loan]').count()).toBe(data.loans.length);
      const first = data.loans[0];
      const text = await page.locator('[data-loan]').first().innerText();
      expect(text).toContain(first.borrowerName);
      expect(text).toContain(first.ratingWord);
      expect(text).toContain(sum(first.amount));
    });

    test('«Штрафы» и «Разрывы» у здорового банка: понятные пустые состояния без ошибок', async () => {
      const page = await app.newPage();
      await login(page, 'Альфа', '/bank/finance', '[role="tab"]');
      await tab(page, 'Штрафы');
      expect(await page.innerText('main')).toContain('Штрафов нет');
      await tab(page, 'Разрывы');
      await page.waitForSelector('text=Разрывов не предвидится');
      expect(await page.locator('main [role="alert"]').count()).toBe(0);
    });

    test('кассовый разрыв во вкладке «Разрывы»: сообщение и ссылка на календарь', async () => {
      await app.sql`insert into banker.cash_flows (bank_id, due_day, kind, direction, amount, memo)
        values (${gammaId}, 5, 'principal', 'out', ${BN(5000).toFixed(2)}, 'Тестовый платёж')`;
      const page = await app.newPage();
      await login(page, 'Гамма', '/bank/finance', '[role="tab"]');
      await tab(page, 'Разрывы');
      await page.waitForSelector('[data-gap]');
      expect(await page.locator('[data-gap]').first().innerText()).toContain('ОПАСНОСТЬ! 5-го числа');
      expect(await page.getByRole('link', { name: 'Открыть календарь денег' }).getAttribute('href')).toBe('/bank/calendar');
    });

    test('пустые списки (нет обязательств, платежей, кредитов, штрафов) показаны словами, без ошибок', async () => {
      const page = await app.newPage();
      await login(page, 'Альфа', '/bank/finance', '[role="tab"]');
      await page.route('**/api/bank/finance', async (route: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
        const res = await route.fetch();
        const body = JSON.parse(await res.text());
        Object.assign(body, { obligations: [], payments: [], loans: [], fines: [], totalFines: '0.00' });
        await route.fulfill({ response: res, body: JSON.stringify(body) });
      });
      await page.goto(`${app.url}/bank/finance`);
      await page.waitForSelector('[role="tab"]');
      expect(await page.innerText('main')).toContain('Обязательств нет');
      await tab(page, 'Предстоящие платежи');
      expect(await page.innerText('main')).toContain('Платежей в ближайший месяц нет');
      await tab(page, 'Кредитные риски');
      expect(await page.innerText('main')).toContain('Выданных кредитов нет');
      await tab(page, 'Штрафы');
      expect(await page.innerText('main')).toContain('Штрафов нет');
      expect(await page.locator('main [role="alert"]').count()).toBe(0);
    });

    test('после закрытия дня с нарушением во вкладке «Штрафы» появляется запись с причиной; норматив красный со штрафом за день', async () => {
      const r = await commitOp(app.sql, {
        bankId: betaId, idempotencyKey: 'key-beta-violation',
        input: { type: 'loan', loanType: 'corporate', borrowerId: 'b01', amount: BN(100), rate: D('0.15'), termDays: 30, collateral: 'none', paymentMode: 'at_maturity' },
      });
      if (r.status === 'rejected') throw new Error(`подготовка: ${JSON.stringify(r.blockers)}`);
      await closeDay(app.sql, gameId);
      const page = await app.newPage();
      await login(page, 'Бета', '/bank/finance', '[role="tab"]');
      const data = await json(page, '/api/bank/finance');
      expect(data.fines.length).toBeGreaterThan(0);
      await tab(page, 'Штрафы');
      const row = page.locator('[data-fine]').first();
      const text = await row.innerText();
      expect(text).toContain(data.fines[0].reason);
      expect(text).toContain(sum(data.fines[0].fine));
      expect(await page.innerText('main')).toContain(`Всего штрафов: ${sum(data.totalFines)}`);
      await tab(page, 'Нормативы');
      const red = page.locator('[data-norm][data-status="red"]').first();
      expect(await red.innerText()).toMatch(/Штраф за день: .*(млн|млрд|сумов)/);
    });
  });

  // ------------------------------------------------------------ история

  describe('история', () => {
    test('операции и новости по убыванию дней; без технических слов; фильтр «Только мои операции»', async () => {
      const r = await commitOp(app.sql, { bankId: alphaId, idempotencyKey: 'key-alpha-history', input: { type: 'raise', instrument: 'deposit_corp', amount: BN(10), termDays: 30 } });
      expect(r.status).toBe('applied');
      await app.sql`insert into banker.news (game_id, bank_id, day, kind, text) values (${gameId}, ${alphaId}, 1, 'info', 'Ставки на рынке выросли на 2%.')`;
      const page = await app.newPage();
      await login(page, 'Альфа', '/bank/history', '[data-feed]');
      await page.waitForSelector('[data-feed="operation"]');
      const items = await page.locator('[data-feed]').evaluateAll((els: Element[]) => els.map((e) => ({ kind: e.getAttribute('data-feed'), day: Number(e.getAttribute('data-day')), text: e.textContent ?? '' })));
      const days = items.map((i: { day: number }) => i.day);
      expect([...days].sort((a, b) => b - a)).toEqual(days);
      const op = items.find((i: { kind: string; text: string }) => i.kind === 'operation' && i.text.includes('Привлечено: депозит предприятий'))!;
      expect(op.text).toContain('+10 млрд сумов');
      expect(items.some((i: { kind: string; text: string }) => i.kind === 'news' && i.text.includes('Ставки на рынке выросли на 2%.'))).toBe(true);
      for (const i of items) expect(i.text).not.toMatch(/ACCRUED|accrual|дебет|проводк/i);
      await page.getByLabel('Только мои операции').check();
      expect(await page.locator('[data-feed="news"]').count()).toBe(0);
      expect(await page.locator('[data-feed="operation"]').count()).toBeGreaterThan(0);
      await page.getByLabel('Только мои операции').uncheck();
      expect(await page.locator('[data-feed="news"]').count()).toBeGreaterThan(0);
    });

    test('пустая история и пустые новости: понятные пустые состояния', async () => {
      const page = await app.newPage();
      await login(page, 'Альфа', '/bank/history', '[data-feed]');
      await page.route('**/api/bank/history**', (route: any) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[]}' })); // eslint-disable-line @typescript-eslint/no-explicit-any
      await page.route('**/api/bank/news**', (route: any) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[]}' })); // eslint-disable-line @typescript-eslint/no-explicit-any
      await page.goto(`${app.url}/bank/history`);
      await page.waitForSelector('text=Пока ничего не происходило');
      expect(await page.locator('main [role="alert"]').count()).toBe(0);
    });
  });

  // ------------------------------------------------------------ рейтинг

  describe('рейтинг', () => {
    test('место и прибыль; свой банк выделен; банк без лицензии внизу «вне зачёта»', async () => {
      // «Гамма» с искусственным платежом в 5000 млрд получает огромные штрафы, а при автоматической проверке движок
      // может отозвать её лицензию сам — для проверки порядка в таблице сначала возвращаем всем банкам лицензии
      await app.sql`update banker.banks set status = 'active', revoked_day = null where game_id = ${gameId}`;
      const page = await app.newPage();
      await login(page, 'Альфа', '/bank/rating', '[data-rank-row]');
      const data = await json(page, '/api/rating');
      expect(await page.locator('[data-rank-row]').count()).toBe(3);
      const mine = page.locator('[data-rank-row][data-mine="true"]');
      expect(await mine.count()).toBe(1);
      expect(await mine.innerText()).toContain('Альфа');
      expect(await mine.getAttribute('aria-current')).toBe('true');
      const rows = await page.locator('[data-rank-row]').evaluateAll((els: Element[]) => els.map((e) => e.textContent ?? ''));
      data.rows.forEach((r: { name: string; netProfit: string; rank: number | null }, i: number) => {
        expect(rows[i]).toContain(r.name);
        expect(rows[i]).toContain(sum(r.netProfit));
        expect(rows[i].startsWith(String(r.rank))).toBe(true);
      });
      await app.sql`update banker.banks set status = 'revoked' where id = ${gammaId}`;
      try {
        await page.reload();
        await page.waitForSelector('[data-rank-row]');
        const last = page.locator('[data-rank-row]').last();
        expect(await last.innerText()).toContain('Гамма');
        expect(await last.innerText()).toContain('вне зачёта: лицензия отозвана');
        expect(await page.innerText('main')).toContain('Вы на');
      } finally {
        await app.sql`update banker.banks set status = 'active' where id = ${gammaId}`;
      }
    });
  });

  // ------------------------------------------------------------ «Как это считается» и справка

  describe('как это считается и справка', () => {
    test('страница «Как это считается» открывается без входа: формулы, пример из ТЗ и явный список упрощений', async () => {
      const res = await fetch(`${app.url}/rules`);
      expect(res.status).toBe(200);
      const page = await app.newPage();
      await page.goto(`${app.url}/rules`);
      expect(new URL(page.url()).pathname).toBe('/rules');
      const text = await page.innerText('main');
      expect(text).toContain('Как это считается');
      for (const word of ['CAR', 'LCR', 'NSFR', 'Резерв', 'Крупный риск', 'Проценты простые']) expect(text).toContain(word);
      expect(text).toMatch(/200 млрд × 18% × 30 \/ 365 = 2 958 904 109,59 сума/);
      expect(text).toContain('Что здесь упрощено');
      expect(await page.locator('[data-testid="simplifications"] li').count()).toBeGreaterThanOrEqual(6);
      expect(await page.locator('[data-testid="simplifications"]').innerText()).toMatch(/валют/i);
      expect(await page.locator('[data-testid="simplifications"]').innerText()).toMatch(/Базел/);
    });

    test('справка внутри игры: все термины из словаря и ссылка на «Как это считается»; на странице входа тоже есть ссылка', async () => {
      const page = await app.newPage();
      await login(page, 'Альфа', '/bank/help', 'h1');
      const text = await page.innerText('main');
      for (const key of ['free_cash', 'car', 'liquidity', 'roa', 'repo']) expect(text, key).toContain(GLOSSARY[key].title);
      expect(await page.getByRole('link', { name: 'Как это считается' }).getAttribute('href')).toBe('/rules');
      const guest = await app.newPage();
      await guest.goto(app.url);
      expect(await guest.getByRole('link', { name: 'Как это считается' }).getAttribute('href')).toBe('/rules');
    });

    test('в навигации есть «История»', async () => {
      const page = await app.newPage();
      await login(page, 'Альфа', '/bank', 'nav');
      await page.getByRole('navigation').getByRole('link', { name: 'История', exact: true }).click();
      await page.waitForURL('**/bank/history');
    });
  });

  test('на ширине 375 px страницы не прокручиваются вбок', async () => {
    const page = await app.newPage({ width: 375, height: 800 });
    await login(page, 'Бета', '/bank/finance', '[role="tab"]');
    for (const name of ['Обязательства', 'Предстоящие платежи', 'Нормативы', 'Штрафы', 'Дебиторы и кредиторы', 'Кредитные риски', 'Разрывы']) {
      await tab(page, name);
      expect(await overflow(page), name).toBeLessThanOrEqual(0);
    }
    for (const path of ['/bank/history', '/bank/rating', '/bank/help', '/rules']) {
      await page.goto(`${app.url}${path}`);
      await page.waitForSelector('h1');
      expect(await overflow(page), path).toBeLessThanOrEqual(0);
    }
  });
});
