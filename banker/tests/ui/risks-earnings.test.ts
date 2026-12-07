import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import Decimal from 'decimal.js';
import { BN } from '../../src/engine/money';
import { formatSum } from '../../src/lib/format';
import { GLOSSARY } from '../../src/lib/glossary';
import { hashPassword } from '../../src/server/auth';
import { addBank, advanceToDay, createGame, startGame } from '../../src/server/service';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
type Page = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const sum = (v: string) => formatSum(new Decimal(v));

maybe('страницы «Риски» и «Сколько я зарабатываю»', () => {
  let app: App;
  let gameId: string;
  let betaId: string;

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

  beforeAll(async () => {
    app = await startApp();
    ({ gameId } = await createGame(app.sql, { name: 'Занятие', seed: 10 }));
    await addBank(app.sql, gameId, { name: 'Альфа', passwordHash: hashPassword('пароль') });
    betaId = (await addBank(app.sql, gameId, { name: 'Бета', passwordHash: hashPassword('пароль') })).bankId;
    await startGame(app.sql, gameId);
  }, 180_000);
  afterAll(async () => { await app?.stop(); });

  describe('сколько я зарабатываю: первый день', () => {
    test('данных мало: годовые показатели «пока мало данных», три колонки, светофор и строка «За сегодня банк…»', async () => {
      const page = await app.newPage();
      await login(page, 'Альфа', '/bank/earnings', '[data-earnings]');
      const text = await page.innerText('main');
      expect(text).toContain('Доходы');
      expect(text).toContain('Расходы');
      for (const col of ['Получено деньгами', 'Начислено, но ещё не получено', 'Ожидается в будущем']) {
        expect(await page.locator('[data-table="income"] thead').innerText()).toContain(col);
        expect(await page.locator('[data-table="expenses"] thead').innerText()).toContain(col);
      }
      expect(await page.locator('[data-table="income"] tbody tr[data-line]').count()).toBe(5);
      expect(await page.locator('[data-table="expenses"] tbody tr[data-line]').count()).toBe(8);
      expect(await page.locator('[data-ratio]').count()).toBe(3);
      for (const key of ['roa', 'roe', 'nim']) expect(await page.locator(`[data-ratio="${key}"]`).innerText()).toContain('пока мало данных');
      expect(text).toMatch(/За сегодня банк (заработал|потерял) /);
      expect(await page.locator('[data-testid="traffic"] [data-status]').count()).toBe(1);
      expect(text).toMatch(/Почему три колонки/);
    });
  });

  describe('риски', () => {
    test('пять карточек: уровень значком и словом, возможный ущерб, причина простыми словами, способы решения', async () => {
      const page = await app.newPage();
      await login(page, 'Альфа', '/bank/risks', '[data-risk]');
      const data = await json(page, '/api/bank/risks');
      expect(await page.locator('[data-risk]').count()).toBe(5);
      for (const r of data.risks) {
        const card = page.locator(`[data-risk="${r.key}"]`);
        const text = await card.innerText();
        expect(text, r.key).toContain(r.title);
        expect(text, r.key).toMatch(/[✓⚠✕] (низкий|средний|высокий) риск/);
        expect(text, r.key).toContain(`${r.levelWord} риск`);
        expect(text, r.key).toContain(`Возможный ущерб: ${sum(r.damage)}`);
        expect(text, r.key).toContain(r.cause);
        expect(await card.locator('[data-solution]').count(), r.key).toBe(r.solutions.length);
        for (const s of r.solutions) {
          const el = card.locator('[data-solution]', { hasText: s.label });
          expect(await el.count(), s.label).toBeGreaterThan(0);
          if (s.href) expect(await el.first().getAttribute('href'), s.label).toBe(s.href);
        }
      }
    });

    test('кнопка-способ решения ведёт на нужный экран; «Что это значит?» открывает пояснение', async () => {
      const page = await app.newPage();
      await login(page, 'Альфа', '/bank/risks', '[data-risk]');
      const card = page.locator('[data-risk="liquidity"]');
      await card.getByRole('button', { name: /Что это значит/ }).click();
      expect(await card.locator('[data-testid="help-panel"]').innerText()).toContain(GLOSSARY.liquidity.text);
      await card.locator('[data-solution][href="/bank/calendar"]').first().click();
      await page.waitForURL('**/bank/calendar');
    });

    test('кассовый разрыв делает «Хватит ли денег» высоким риском со ссылкой на рынок', async () => {
      await app.sql`insert into banker.cash_flows (bank_id, due_day, kind, direction, amount, memo)
        values (${betaId}, 5, 'principal', 'out', ${BN(5000).toFixed(2)}, 'Тестовый платёж')`;
      const page = await app.newPage();
      await login(page, 'Бета', '/bank/risks', '[data-risk]');
      const card = page.locator('[data-risk="liquidity"]');
      expect(await card.innerText()).toContain('высокий риск');
      expect(await card.locator('[data-risk-level]').getAttribute('data-risk-level')).toBe('high');
      expect(await card.locator('[data-solution][href="/bank/market"]').count()).toBe(1);
      expect(await card.innerText()).toContain('ОПАСНОСТЬ! 5-го числа');
    });
  });

  describe('сколько я зарабатываю: после нескольких дней', () => {
    test('начисленный, но не выплаченный процент не попадает в «Получено деньгами»; цифры страницы совпадают с данными сервера', async () => {
      await advanceToDay(app.sql, gameId, 6);
      const page = await app.newPage();
      await login(page, 'Альфа', '/bank/earnings', '[data-earnings]');
      await page.waitForFunction(() => !/пока мало данных/.test(document.querySelector('[data-ratio="roa"]')?.textContent ?? ''));
      const data = await json(page, '/api/bank/earnings');
      const loans = data.income.find((x: { key: string }) => x.key === 'loan_interest');
      expect(new Decimal(loans.accruedUnpaid).gt(0)).toBe(true);
      const row = page.locator('[data-table="income"] tr[data-line="loan_interest"]');
      const cells = await row.locator('td').allInnerTexts();
      expect(cells[0]).toBe(sum(loans.received));
      expect(cells[1]).toBe(sum(loans.accruedUnpaid));
      expect(cells[2]).toBe(sum(loans.expected));
      expect(cells[0]).toBe('0 сумов');        // день выплаты процентов ещё не наступил
      expect(cells[1]).not.toBe('0 сумов');
      for (const kind of ['income', 'expenses'] as const) {
        for (const line of data[kind]) {
          const t = await page.locator(`[data-table="${kind}"] tr[data-line="${line.key}"] td`).allInnerTexts();
          expect(t, line.key).toEqual([sum(line.received), sum(line.accruedUnpaid), sum(line.expected)]);
        }
      }
      expect(await page.locator('[data-total="net"]').innerText()).toContain(sum(data.netProfit));
      expect(await page.locator('[data-total="gross-interest"]').innerText()).toContain(sum(data.grossInterestProfit));
      expect(await page.locator('[data-total="net-interest"]').innerText()).toContain(sum(data.netInterestProfit));
      for (const key of ['roa', 'roe', 'nim']) expect(await page.locator(`[data-ratio="${key}"]`).innerText(), key).toMatch(/\d+(,\d+)?%/);
      expect(await page.locator('[data-testid="traffic"]').innerText()).toContain(data.trafficWord);
    });

    test('«Что это значит?» у показателей доходности и у «начислено»', async () => {
      const page = await app.newPage();
      await login(page, 'Альфа', '/bank/earnings', '[data-earnings]');
      for (const key of ['roa', 'roe', 'nim']) {
        const box = page.locator(`[data-ratio="${key}"]`);
        await box.getByRole('button', { name: /Что это значит/ }).click();
        expect(await box.locator('[data-testid="help-panel"]').innerText()).toContain(GLOSSARY[key].text);
      }
    });

    test('на ширине 375 px страницы не прокручиваются вбок', async () => {
      const page = await app.newPage({ width: 375, height: 800 });
      await login(page, 'Альфа', '/bank/earnings', '[data-earnings]');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await page.goto(`${app.url}/bank/risks`);
      await page.waitForSelector('[data-risk]');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    });
  });
});
