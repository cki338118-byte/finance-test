import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BN, D } from '../../src/engine/money';
import { GLOSSARY } from '../../src/lib/glossary';
import { hashPassword } from '../../src/server/auth';
import { addBank, closeDay, createGame, startGame, triggerEvent } from '../../src/server/service';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
type Page = any; // eslint-disable-line @typescript-eslint/no-explicit-any

maybe('главная страница банка', () => {
  let app: App;
  let gameId: string;
  let alphaId: string;
  let betaId: string;

  const login = async (page: Page, team: string) => {
    await page.goto(app.url);
    await page.fill('input[name="team"]', team);
    await page.fill('input[name="password"]', 'пароль');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/bank');
  };
  const overview = async (page: Page) => JSON.parse(await (await page.request.get(`${app.url}/api/bank/overview`)).text());

  beforeAll(async () => {
    app = await startApp();
    ({ gameId } = await createGame(app.sql, { name: 'Занятие', seed: 5 }));
    alphaId = (await addBank(app.sql, gameId, { name: 'Альфа', passwordHash: hashPassword('пароль') })).bankId;
    betaId = (await addBank(app.sql, gameId, { name: 'Бета', passwordHash: hashPassword('пароль') })).bankId;
    await startGame(app.sql, gameId);
  }, 180_000);
  afterAll(async () => { await app?.stop(); });

  test('три ответа: заголовки и тексты из данных сервера', async () => {
    const page = await app.newPage();
    await login(page, 'Альфа');
    await page.waitForSelector('[data-testid="answer-money"]');
    const data = await overview(page);
    expect(await page.innerText('[data-testid="answer-money"]')).toContain('Сколько у меня денег?');
    expect(await page.innerText('[data-testid="answer-money"]')).toContain(data.threeAnswers.money);
    expect(await page.innerText('[data-testid="answer-earned"]')).toContain('Сколько я заработал?');
    expect(await page.innerText('[data-testid="answer-earned"]')).toContain(data.threeAnswers.earned);
    expect(await page.innerText('[data-testid="answer-problems"]')).toContain('Какие проблемы могут возникнуть?');
    expect(await page.innerText('[data-testid="answer-problems"]')).toContain(data.threeAnswers.problems);
    expect(data.threeAnswers.problems).toContain('Всё хорошо');
  });

  test('девять показателей: значок, слово состояния и «Что это значит?» с текстом из словаря', async () => {
    const page = await app.newPage();
    await login(page, 'Альфа');
    await page.waitForSelector('[data-kpi]');
    const data = await overview(page);
    expect(await page.locator('[data-kpi]').count()).toBe(9);
    for (const k of data.kpis) {
      const card = page.locator(`[data-kpi="${k.help}"]`);
      const text = await card.innerText();
      expect(text, k.key).toContain(k.label);
      expect(text, k.key).toMatch(/✓ всё хорошо|⚠ есть риск|✕ нужно решение/);
      expect(text, k.key).not.toMatch(/undefined|NaN|\d{4,}\.\d{2}/);
    }
    const card = page.locator('[data-kpi="free_cash"]');
    await card.getByRole('button', { name: /Что это значит/ }).click();
    expect(await card.locator('[data-testid="help-panel"]').innerText()).toContain(GLOSSARY.free_cash.text);
    // суммы читаются по-человечески
    expect(await page.locator('[data-kpi="total_cash"]').innerText()).toMatch(/млрд сумов/);
  });

  test('четыре большие кнопки ведут на свои экраны', async () => {
    const page = await app.newPage();
    await login(page, 'Альфа');
    await page.waitForSelector('[data-kpi]');
    const expected: [string, string][] = [
      ['Привлечь деньги', '/bank/raise'], ['Выдать кредит', '/bank/lend'],
      ['Межбанковский рынок', '/bank/market'], ['Финансы и риски', '/bank/finance'],
    ];
    for (const [name, href] of expected) {
      const link = page.getByRole('main').getByRole('link', { name, exact: true });
      expect(await link.getAttribute('href'), name).toBe(href);
    }
    await page.getByRole('main').getByRole('link', { name: 'Финансы и риски', exact: true }).click();
    await page.waitForURL('**/bank/finance');
  });

  test('ближайшие платежи: список с датами по-человечески', async () => {
    const page = await app.newPage();
    await login(page, 'Альфа');
    await page.waitForSelector('[data-testid="upcoming"]');
    const items = await page.locator('[data-testid="upcoming"] li').allInnerTexts();
    expect(items.length).toBeGreaterThan(0);
    expect(items.length).toBeLessThanOrEqual(6);
    for (const t of items) expect(t).toMatch(/\d+-го числа .*(млрд|млн|сумов)/);
  });

  test('кассовый разрыв: красное «ОПАСНОСТЬ!» со ссылкой «Что делать» на календарь', async () => {
    await app.sql`insert into banker.cash_flows (bank_id, due_day, kind, direction, amount, memo)
      values (${betaId}, 5, 'principal', 'out', ${BN(5000).toFixed(2)}, 'Тестовый платёж')`;
    const page = await app.newPage();
    await login(page, 'Бета');
    await page.waitForSelector('[data-testid="gap-alert"]');
    const text = await page.innerText('[data-testid="gap-alert"]');
    expect(text).toMatch(/^✕ ОПАСНОСТЬ! 5-го числа вашему банку не хватит .* для платежа\./);
    expect(await page.locator('[data-testid="gap-alert"].danger').count()).toBe(1);
    await page.getByRole('link', { name: 'Что делать' }).click();
    await page.waitForURL('**/bank/calendar');
    // у здорового банка предупреждения нет
    const alpha = await app.newPage();
    await login(alpha, 'Альфа');
    await alpha.waitForSelector('[data-kpi]');
    expect(await alpha.locator('[data-testid="gap-alert"]').count()).toBe(0);
  });

  test('предложение крупного вкладчика видно на главной и ведёт к «Привлечь деньги»', async () => {
    const page = await app.newPage();
    await login(page, 'Альфа');
    await page.waitForSelector('[data-kpi]');
    await triggerEvent(app.sql, gameId, { type: 'big_depositor', bankId: alphaId, amount: BN(50), termDays: 30, rate: D('0.17'), expiresDay: 3 });
    await page.waitForSelector('[data-testid="offer"]', { timeout: 8000 });
    expect(await page.innerText('[data-testid="offer"]')).toContain('Крупный вкладчик готов внести 50 млрд сумов на 30 дней под 17% годовых');
    expect(await page.locator('[data-testid="offer"] a[href="/bank/raise"]').count()).toBe(1);
  });

  test('данные обновляются сами: после закрытия дня значения меняются без перезагрузки за несколько секунд', async () => {
    const page = await app.newPage();
    await login(page, 'Альфа');
    await page.waitForSelector('[data-kpi]');
    const before = (await page.textContent('[data-kpi="total_profit"]')) ?? '';
    await closeDay(app.sql, gameId);
    await page.waitForFunction((was: string) => {
      const el = document.querySelector('[data-kpi="total_profit"]');
      return !!el && el.textContent !== was;
    }, before, { timeout: 6500 });
    expect(await page.textContent('[data-kpi="total_profit"]')).not.toBe(before);
  });

  test('загрузка и ошибка сети показаны словами, «Повторить» помогает', async () => {
    const page = await app.newPage();
    await login(page, 'Альфа');
    await page.waitForSelector('[data-kpi]');
    await page.route('**/api/bank/overview', async (route: any) => { await new Promise((r) => setTimeout(r, 1200)); await route.continue(); }); // eslint-disable-line @typescript-eslint/no-explicit-any
    await page.goto(`${app.url}/bank`);
    await page.waitForSelector('text=Загружаем');
    await page.waitForSelector('[data-kpi]');
    await page.unroute('**/api/bank/overview');
    await page.route('**/api/bank/overview', (route: any) => route.abort()); // eslint-disable-line @typescript-eslint/no-explicit-any
    await page.goto(`${app.url}/bank`);
    await page.waitForSelector('text=Нет связи с сервером');
    expect(await page.locator('[data-kpi]').count()).toBe(0);
    await page.unroute('**/api/bank/overview');
    await page.getByRole('button', { name: 'Повторить' }).click();
    await page.waitForSelector('[data-kpi]');
  });

  test('на ширине 375 px нет горизонтальной прокрутки, карточки в один столбец', async () => {
    const page = await app.newPage({ width: 375, height: 800 });
    await login(page, 'Альфа');
    await page.waitForSelector('[data-kpi]');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    const boxes = await page.locator('[data-kpi]').evaluateAll((els: Element[]) => els.slice(0, 3).map((e) => e.getBoundingClientRect().left));
    expect(new Set(boxes).size).toBe(1);
  });
});
