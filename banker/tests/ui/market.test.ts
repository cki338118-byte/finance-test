import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BN, D } from '../../src/engine/money';
import { hashPassword } from '../../src/server/auth';
import { addBank, createGame, listOrders, startGame, verifyRoundBalance } from '../../src/server/service';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
type Page = any; // eslint-disable-line @typescript-eslint/no-explicit-any

maybe('межбанковский рынок', () => {
  let app: App;
  let gameId: string;
  let betaId: string;
  let alpha: Page;
  let beta: Page;

  const login = async (page: Page, team: string) => {
    await page.goto(app.url);
    await page.fill('input[name="team"]', team);
    await page.fill('input[name="password"]', 'пароль');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/bank');
    await page.goto(`${app.url}/bank/market`);
    await page.waitForSelector('#order-form');
  };
  const api = async (page: Page, path: string) => JSON.parse(await (await page.request.get(`${app.url}${path}`)).text());
  const cash = async (page: Page) => D((await api(page, '/api/bank/overview')).kpis.find((k: { key: string }) => k.key === 'total_cash').value);
  const deals = async (bankId: string, kind: string) => (await app.sql`select count(*)::int as n from banker.deals where bank_id = ${bankId} and kind = ${kind}`)[0].n as number;

  /** Размещает заявку через форму и возвращает её номер из ответа сервера (текст уведомления ждать нельзя: он живёт 5 секунд и мог остаться от прошлого действия). */
  async function place(page: Page, o: { side: 'offer' | 'request'; amount: string; rate: string; term: number }): Promise<string> {
    await page.locator(`#order-form input[name="side"][value="${o.side}"]`).check();
    await page.fill('#order-form [data-field="amount"] input', o.amount);
    await page.fill('#order-form input[name="rate"]', o.rate);
    await page.fill('#order-form [data-field="term"] input[type="number"]', String(o.term));
    const [resp] = await Promise.all([
      page.waitForResponse((r: { url(): string; request(): { method(): string } }) => r.url().includes('/api/market/place') && r.request().method() === 'POST'),
      page.getByRole('button', { name: 'Разместить заявку' }).click(),
    ]);
    expect(resp.status()).toBe(200);
    return JSON.parse(await resp.text()).orderId as string;
  }

  /** Нажимает «Принять» и ждёт ответ сервера на принятие. */
  async function accept(page: Page, card: Page, how: 'click' | 'dblclick' = 'click'): Promise<void> {
    const button = card.getByRole('button', { name: 'Принять' });
    const [resp] = await Promise.all([
      page.waitForResponse((r: { url(): string; request(): { method(): string } }) => r.url().includes('/api/market/take') && r.request().method() === 'POST'),
      how === 'click' ? button.click() : button.dblclick(),
    ]);
    expect(resp.status()).toBe(200);
  }

  beforeAll(async () => {
    app = await startApp();
    ({ gameId } = await createGame(app.sql, { name: 'Занятие', seed: 8 }));
    await addBank(app.sql, gameId, { name: 'Альфа', passwordHash: hashPassword('пароль') });
    betaId = (await addBank(app.sql, gameId, { name: 'Бета', passwordHash: hashPassword('пароль') })).bankId;
    await startGame(app.sql, gameId);
    alpha = await app.newPage();
    beta = await app.newPage();
    await login(alpha, 'Альфа');
    await login(beta, 'Бета');
  }, 180_000);
  afterAll(async () => { await app?.stop(); });

  test('пустая доска: понятные подписи вместо пустоты', async () => {
    expect(await beta.innerText('main')).toContain('Заявок других банков пока нет');
    expect(await alpha.innerText('main')).toContain('У вас нет открытых заявок');
  });

  test('«Дам в долг 10 млрд на 5 дней под 16%»: у другого банка заявка появляется сама, с названием, надёжностью и пояснением', async () => {
    const id = await place(alpha, { side: 'offer', amount: '10', rate: '16', term: 5 });
    const card = beta.locator(`[data-order="${id}"]`);
    await card.waitFor({ timeout: 7000 });
    const text = await card.innerText();
    expect(text).toContain('Альфа');
    expect(text).toContain('Даёт в долг');
    expect(text).toMatch(/надёжный|есть вопросы|рискованный/);
    expect(text).toContain('Вы получите 10 млрд сумов на 5 дней под 16% годовых');
    expect(text).toContain('Вернуть деньги и проценты нужно 5-го числа');
    // у автора заявка в «Моих заявках», принять её нельзя
    const mine = alpha.locator(`[data-mine="${id}"]`);
    await mine.waitFor();
    expect(await mine.getByRole('button', { name: 'Принять' }).count()).toBe(0);
    expect(await mine.getByRole('button', { name: 'Снять' }).count()).toBe(1);
    expect(await alpha.locator(`[data-order="${id}"]`).count()).toBe(0);
  });

  test('принятие целиком: деньги обоих банков меняются зеркально, в обоих календарях появился платёж, баланс сходится', async () => {
    const id = await place(alpha, { side: 'offer', amount: '10', rate: '16', term: 5 });
    const card = beta.locator(`[data-order="${id}"]`);
    await card.waitFor({ timeout: 7000 });
    const [a0, b0] = [await cash(alpha), await cash(beta)];
    await accept(beta, card);
    expect((await cash(alpha)).minus(a0).toFixed(2)).toBe(BN(-10).toFixed(2));
    expect((await cash(beta)).minus(b0).toFixed(2)).toBe(BN(10).toFixed(2));
    const day5 = async (page: Page) => (await api(page, '/api/bank/calendar?mode=week&anchor=1')).days.find((d: { day: number }) => d.day === 5).lines.map((l: { memo: string }) => l.memo).join('|');
    expect(await day5(alpha)).toContain('Возврат межбанковского займа');
    expect(await day5(beta)).toContain('Возврат межбанковского кредита');
    expect(await beta.locator(`[data-order="${id}"]`).count()).toBe(0);
    expect((await verifyRoundBalance(app.sql, gameId)).ok).toBe(true);
  });

  test('частичное принятие: 4 млрд из 10, остаток 6 млрд остаётся на доске', async () => {
    const id = await place(alpha, { side: 'offer', amount: '10', rate: '16', term: 5 });
    const card = beta.locator(`[data-order="${id}"]`);
    await card.waitFor({ timeout: 7000 });
    await card.locator('input[inputmode="decimal"]').fill('4');
    await accept(beta, card);
    await beta.waitForFunction((oid: string) => /осталось 6 млрд сумов/.test(document.querySelector(`[data-order="${oid}"]`)?.textContent ?? ''), id, { timeout: 7000 });
    const left = (await listOrders(app.sql, gameId)).find((o) => o.id === id)!;
    expect(left.remaining.toFixed(2)).toBe(BN(6).toFixed(2));
  });

  test('«Нужны деньги» работает зеркально: другой банк даёт в долг и получает проценты', async () => {
    const id = await place(beta, { side: 'request', amount: '5', rate: '17', term: 3 });
    const card = alpha.locator(`[data-order="${id}"]`);
    await card.waitFor({ timeout: 7000 });
    const text = await card.innerText();
    expect(text).toContain('Просит в долг');
    expect(text).toContain('Вы дадите в долг 5 млрд сумов на 3 дня под 17% годовых');
    const [a0, b0] = [await cash(alpha), await cash(beta)];
    await accept(alpha, card);
    expect((await cash(alpha)).minus(a0).toFixed(2)).toBe(BN(-5).toFixed(2));
    expect((await cash(beta)).minus(b0).toFixed(2)).toBe(BN(5).toFixed(2));
  });

  test('свою заявку можно снять: она исчезает с доски у других', async () => {
    const id = await place(alpha, { side: 'offer', amount: '2', rate: '15', term: 2 });
    await beta.locator(`[data-order="${id}"]`).waitFor({ timeout: 7000 });
    await alpha.locator(`[data-mine="${id}"]`).getByRole('button', { name: 'Снять' }).click();
    await alpha.waitForSelector(`[data-mine="${id}"]`, { state: 'detached' });
    await beta.waitForSelector(`[data-order="${id}"]`, { state: 'detached', timeout: 7000 });
  });

  test('ошибки по-русски: меньше минимального лота — у поля суммы; у банка не хватает денег — в карточке заявки', async () => {
    await alpha.locator('#order-form input[name="side"][value="offer"]').check();
    await alpha.fill('#order-form [data-field="amount"] input', '0,1');
    await alpha.fill('#order-form input[name="rate"]', '16');
    await alpha.getByRole('button', { name: 'Разместить заявку' }).click();
    await alpha.waitForSelector('#order-form [data-field="amount"] [role="alert"]');
    expect(await alpha.innerText('#order-form [data-field="amount"] [role="alert"]')).toContain('Минимальная сумма сделки');

    const id = await place(beta, { side: 'request', amount: '5000', rate: '17', term: 3 });
    const card = alpha.locator(`[data-order="${id}"]`);
    await card.waitFor({ timeout: 7000 });
    await card.locator('input[inputmode="decimal"]').fill('5000');
    await card.getByRole('button', { name: 'Принять' }).click();
    await card.locator('[role="alert"]').waitFor();
    expect(await card.locator('[role="alert"]').innerText()).toMatch(/не хватает денег/);
    await beta.locator(`[data-mine="${id}"]`).getByRole('button', { name: 'Снять' }).click();
  });

  test('двойной клик «Принять» даёт одну сделку', async () => {
    const id = await place(alpha, { side: 'offer', amount: '3', rate: '16', term: 4 });
    const card = beta.locator(`[data-order="${id}"]`);
    await card.waitFor({ timeout: 7000 });
    const before = await deals(betaId, 'interbank_borrow');
    await accept(beta, card, 'dblclick');
    expect(await deals(betaId, 'interbank_borrow')).toBe(before + 1);
  });

  test('обрыв связи после отправки: повторное «Принять» узнаётся сервером по ключу и не создаёт вторую сделку', async () => {
    // сервер принял 2 млрд из заявки на 4 млрд, а ответ браузер не получил
    const id = await place(alpha, { side: 'offer', amount: '4', rate: '16', term: 4 });
    const card = beta.locator(`[data-order="${id}"]`);
    await card.waitFor({ timeout: 7000 });
    const before = await deals(betaId, 'interbank_borrow');
    await card.locator('input[inputmode="decimal"]').fill('2');
    let first = true;
    await beta.route('**/api/market/take', async (route: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      if (first) { first = false; await route.fetch(); await route.abort(); } else { await route.continue(); }
    });
    try {
      await card.getByRole('button', { name: 'Принять' }).click();
      await card.locator('[role="alert"]').waitFor();
      expect(await card.locator('[role="alert"]').innerText()).toContain('Нет связи с сервером');
      expect(await deals(betaId, 'interbank_borrow')).toBe(before + 1);
      const [retry] = await Promise.all([
        beta.waitForResponse('**/api/market/take'),
        card.getByRole('button', { name: 'Принять' }).click(),
      ]);
      expect(retry.status()).toBe(200);
      expect(JSON.parse(await retry.text()).status).toBe('replayed'); // тот же ключ: сервер узнал уже проведённую сделку
      expect(await deals(betaId, 'interbank_borrow')).toBe(before + 1);
      const left = (await listOrders(app.sql, gameId)).find((o) => o.id === id)!;
      expect(left.remaining.toFixed(2)).toBe(BN(2).toFixed(2));
    } finally {
      await beta.unroute('**/api/market/take');
    }
  });

  test('лучшие ставки по срокам видны над доской', async () => {
    const id = await place(alpha, { side: 'offer', amount: '2', rate: '14', term: 6 });
    await beta.locator(`[data-order="${id}"]`).waitFor({ timeout: 7000 });
    const text = await beta.locator('[data-testid="best"]').innerText();
    expect(text).toContain('6 дней');
    expect(text).toMatch(/14%/);
  });

  test('на ширине 375 px нет горизонтальной прокрутки', async () => {
    const page = await app.newPage({ width: 375, height: 800 });
    await login(page, 'Бета');
    const id = await place(alpha, { side: 'offer', amount: '2', rate: '14', term: 6 });
    await page.locator(`[data-order="${id}"]`).waitFor({ timeout: 7000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });
});
