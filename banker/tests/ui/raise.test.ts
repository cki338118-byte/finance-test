import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BN, D } from '../../src/engine/money';
import { hashPassword } from '../../src/server/auth';
import { addBank, createGame, startGame, triggerEvent } from '../../src/server/service';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
type Page = any; // eslint-disable-line @typescript-eslint/no-explicit-any

maybe('страница «Привлечь деньги»', () => {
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
  const open = async (page: Page, team = 'Альфа') => {
    await login(page, team);
    await page.goto(`${app.url}/bank/raise`);
    await page.waitForSelector('[data-instrument]');
  };
  const deals = async (bankId: string) => (await app.sql`select count(*)::int as n from banker.deals where bank_id = ${bankId}`)[0].n as number;
  const totalCash = async (page: Page) => {
    const data = JSON.parse(await (await page.request.get(`${app.url}/api/bank/overview`)).text());
    return D(data.kpis.find((k: { key: string }) => k.key === 'total_cash').value);
  };
  const choose = async (page: Page, key: string, amount: string) => {
    await page.click(`[data-instrument="${key}"] button`);
    await page.fill('#raise-form input[inputmode="decimal"]', amount);
  };
  const headline = (page: Page) => page.locator('[data-testid="preview-headline"]');

  beforeAll(async () => {
    app = await startApp();
    ({ gameId } = await createGame(app.sql, { name: 'Занятие', seed: 6 }));
    alphaId = (await addBank(app.sql, gameId, { name: 'Альфа', passwordHash: hashPassword('пароль') })).bankId;
    betaId = (await addBank(app.sql, gameId, { name: 'Бета', passwordHash: hashPassword('пароль') })).bankId;
    await startGame(app.sql, gameId);
  }, 180_000);
  afterAll(async () => { await app?.stop(); });

  test('семь карточек: ставка простыми словами, остаток лимита, межбанк ведёт на рынок', async () => {
    const page = await app.newPage();
    await open(page);
    expect(await page.locator('[data-instrument]').count()).toBe(7);
    for (const key of ['deposit_retail', 'deposit_corp', 'current_account', 'bond_issue', 'repo']) {
      const text = await page.locator(`[data-instrument="${key}"]`).innerText();
      expect(text, key).toMatch(/Банк заплатит [\d,]+% годовых/);
    }
    expect(await page.locator('[data-instrument="capital"]').innerText()).toContain('Проценты платить не нужно');
    expect(await page.locator('[data-instrument="deposit_retail"]').innerText()).toContain('Сегодня можно привлечь ещё до 200 млрд сумов');
    expect(await page.locator('[data-instrument="deposit_corp"]').innerText()).toContain('300 млрд сумов');
    const market = page.locator('[data-instrument="interbank"] a');
    expect(await market.getAttribute('href')).toBe('/bank/market');
    const all = await page.locator('main').innerText();
    for (const title of ['Депозиты населения', 'Депозиты предприятий', 'Текущие счета', 'Межбанковский кредит', 'Выпуск облигаций', 'РЕПО', 'Дополнительный капитал акционеров']) {
      expect(all).toContain(title);
    }
  });

  test('депозит предприятий 200 млрд на 30 дней: живой предпросмотр дословно, подтверждение, «Готово!» и деньги на главной выросли', async () => {
    const page = await app.newPage();
    await open(page);
    const before = await totalCash(page);
    const dealsBefore = await deals(alphaId);
    await choose(page, 'deposit_corp', '200');
    await headline(page).waitFor();
    const text = await headline(page).innerText();
    expect(text).toMatch(/^Вы привлечёте 200 млрд сумов на 30 дней под [\d,]+% годовых\. Проценты составят .*Возврат основной суммы — 30-го числа\./);
    const card = await page.locator('#raise-form').innerText();
    expect(card).toContain('Обязательный резерв');
    expect(card).toContain('Платежи по этой операции');
    expect(card).toContain('Деньги');
    await page.getByRole('button', { name: 'Подтвердить' }).click();
    await page.waitForSelector('text=Готово!');
    expect(await page.getByRole('link', { name: 'Открыть календарь денег' }).getAttribute('href')).toBe('/bank/calendar');
    expect(await deals(alphaId)).toBe(dealsBefore + 1);
    expect((await totalCash(page)).minus(before).toFixed(2)).toBe(BN(200).toFixed(2));
  });

  test('двойной быстрый клик «Подтвердить» даёт одну сделку', async () => {
    const page = await app.newPage();
    await open(page);
    const dealsBefore = await deals(alphaId);
    await choose(page, 'deposit_retail', '3');
    await headline(page).waitFor();
    await page.getByRole('button', { name: 'Подтвердить' }).dblclick();
    await page.waitForSelector('text=Готово!');
    expect(await deals(alphaId)).toBe(dealsBefore + 1);
  });

  test('обрыв связи после отправки: повторное «Подтвердить» не создаёт вторую сделку (тот же ключ операции)', async () => {
    const page = await app.newPage();
    await open(page);
    const dealsBefore = await deals(alphaId);
    await choose(page, 'deposit_retail', '2');
    await headline(page).waitFor();
    let first = true;
    await page.route('**/api/bank/commit', async (route: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      if (first) {
        first = false;
        await route.fetch(); // запрос дошёл до сервера и выполнен…
        await route.abort(); // …но ответ браузер не получил
      } else {
        await route.continue();
      }
    });
    await page.getByRole('button', { name: 'Подтвердить' }).click();
    await page.waitForSelector('text=Нет связи с сервером');
    expect(await deals(alphaId)).toBe(dealsBefore + 1);
    await page.getByRole('button', { name: 'Подтвердить' }).click();
    await page.waitForSelector('text=Готово!');
    expect(await deals(alphaId)).toBe(dealsBefore + 1);
  });

  test('условия изменились между предпросмотром и подтверждением: понятное сообщение, предпросмотр обновлён, деньги не списаны', async () => {
    const page = await app.newPage();
    await open(page);
    await choose(page, 'deposit_corp', '5');
    await headline(page).waitFor();
    const first = await headline(page).innerText();
    const dealsBefore = await deals(alphaId);
    await triggerEvent(app.sql, gameId, { type: 'rate_hike', deltaRate: D('0.02') });
    await page.getByRole('button', { name: 'Подтвердить' }).click();
    await page.waitForSelector('text=Условия изменились, посмотрите ещё раз');
    expect(await deals(alphaId)).toBe(dealsBefore);
    await page.waitForFunction((was: string) => document.querySelector('[data-testid="preview-headline"]')?.textContent !== was, first);
    expect(await headline(page).innerText()).not.toBe(first);
    await page.getByRole('button', { name: 'Подтвердить' }).click();
    await page.waitForSelector('text=Готово!');
    expect(await deals(alphaId)).toBe(dealsBefore + 1);
  });

  test('сумма выше дневного лимита: ошибка по-русски у поля ввода, кнопки подтверждения нет', async () => {
    const page = await app.newPage();
    await open(page);
    await choose(page, 'deposit_retail', '9000');
    await page.waitForSelector('#raise-form .field [role="alert"]');
    expect(await page.innerText('#raise-form .field [role="alert"]')).toContain('Сегодня можно привлечь ещё не больше');
    expect(await page.getByRole('button', { name: 'Подтвердить' }).count()).toBe(0);
  });

  test('неверный ввод разбирается на странице и не отправляется на сервер', async () => {
    const page = await app.newPage();
    await open(page);
    const requests: string[] = [];
    page.on('request', (r: { url(): string }) => { if (r.url().includes('/api/bank/preview')) requests.push(r.url()); });
    await choose(page, 'deposit_corp', 'abc');
    await page.waitForSelector('#raise-form .field [role="alert"]');
    expect(await page.innerText('#raise-form .field [role="alert"]')).toContain('Введите число');
    await page.waitForTimeout(700);
    expect(requests).toHaveLength(0);
    expect(await page.locator('[data-testid="preview-headline"]').count()).toBe(0);
  });

  test('текущие счета и капитал акционеров: предпросмотр без срока', async () => {
    const page = await app.newPage();
    await open(page);
    await choose(page, 'current_account', '10');
    await headline(page).waitFor();
    expect(await headline(page).innerText()).toContain('текущие счета (без срока)');
    expect(await page.locator('#raise-form input[type="range"]').count()).toBe(0);
    await choose(page, 'capital', '1');
    await page.waitForFunction(() => document.querySelector('[data-testid="preview-headline"]')?.textContent?.includes('Акционеры внесут 1 млрд сумов'));
    await page.getByRole('button', { name: 'Подтвердить' }).click();
    await page.waitForSelector('text=Готово!');
  });

  test('предложение крупного вкладчика — отдельная карточка с кнопкой «Принять»', async () => {
    await triggerEvent(app.sql, gameId, { type: 'big_depositor', bankId: betaId, amount: BN(50), termDays: 30, rate: D('0.17'), expiresDay: 3 });
    const page = await app.newPage();
    await open(page, 'Бета');
    const offer = page.locator('[data-testid="offer"]');
    await offer.waitFor();
    expect(await offer.innerText()).toContain('Крупный вкладчик готов внести 50 млрд сумов на 30 дней под 17% годовых');
    const dealsBefore = await deals(betaId);
    await offer.getByRole('button', { name: 'Принять' }).click();
    await headline(page).waitFor();
    expect(await headline(page).innerText()).toContain('50 млрд сумов');
    await page.getByRole('button', { name: 'Подтвердить' }).click();
    await page.waitForSelector('text=Готово!');
    expect(await deals(betaId)).toBe(dealsBefore + 1);
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="offer"]').length === 0, undefined, { timeout: 12000 });
  });

  test('предложение вкладчика можно отклонить: карточка пропадает у игрока, в базе «declined», двойной клик не даёт ошибки', async () => {
    await triggerEvent(app.sql, gameId, { type: 'big_depositor', bankId: betaId, amount: BN(40), termDays: 14, rate: D('0.16'), expiresDay: 9 });
    const page = await app.newPage();
    await open(page, 'Бета');
    const offer = page.locator('[data-testid="offer"]');
    await offer.waitFor();
    expect(await offer.getByRole('button').allInnerTexts()).toEqual(['Принять', 'Отклонить']);
    const dealsBefore = await deals(betaId);
    const [resp] = await Promise.all([
      page.waitForResponse((r: { url(): string }) => r.url().includes('/api/bank/offers/decline')),
      offer.getByRole('button', { name: 'Отклонить' }).dblclick(),
    ]);
    expect(resp.status()).toBe(200);
    await offer.waitFor({ state: 'detached' });
    expect(await page.locator('main [role="alert"]').count()).toBe(0);
    expect(await deals(betaId)).toBe(dealsBefore);
    const rows = await app.sql`select status from banker.offers where bank_id = ${betaId} and amount = ${BN(40).toFixed(2)}`;
    expect(rows.map((r) => r.status)).toEqual(['declined']);
    await page.goto(`${app.url}/bank`);
    await page.waitForSelector('[data-kpi]');
    expect(await page.locator('[data-testid="offer"]').count()).toBe(0);
  });

  test('игра на паузе: понятная причина вместо предпросмотра', async () => {
    const { setPaused } = await import('../../src/server/service');
    const page = await app.newPage();
    await open(page);
    await setPaused(app.sql, gameId, true);
    try {
      await choose(page, 'deposit_corp', '1');
      await page.waitForSelector('#raise-form .field [role="alert"]');
      expect(await page.innerText('#raise-form .field [role="alert"]')).toContain('Игра на паузе');
    } finally {
      await setPaused(app.sql, gameId, false);
    }
  });

  test('на ширине 375 px нет горизонтальной прокрутки, в том числе с предпросмотром', async () => {
    const page = await app.newPage({ width: 375, height: 800 });
    await open(page);
    await choose(page, 'deposit_corp', '12,5');
    await headline(page).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });
});
