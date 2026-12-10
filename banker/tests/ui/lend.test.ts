import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { D } from '../../src/engine/money';
import { hashPassword } from '../../src/server/auth';
import { addBank, createGame, startGame } from '../../src/server/service';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
type Page = any; // eslint-disable-line @typescript-eslint/no-explicit-any

maybe('страница «Выдать кредит»', () => {
  let app: App;
  let alphaId: string;

  const login = async (page: Page, team: string) => {
    await page.goto(app.url);
    await page.fill('input[name="team"]', team);
    await page.fill('input[name="password"]', 'пароль');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/bank');
  };
  const open = async (page: Page) => {
    await login(page, 'Альфа');
    await page.goto(`${app.url}/bank/lend`);
    await page.waitForSelector('[data-borrower]');
  };
  const count = async (sqlText: string) => (await app.sql.unsafe(sqlText, [alphaId]))[0].n as number;
  const loans = () => count(`select count(*)::int as n from banker.deals where bank_id = $1 and kind = 'loan'`);
  const cash = async (page: Page) => {
    const data = JSON.parse(await (await page.request.get(`${app.url}/api/bank/overview`)).text());
    return D(data.kpis.find((k: { key: string }) => k.key === 'total_cash').value);
  };
  const options = async (page: Page) => JSON.parse(await (await page.request.get(`${app.url}/api/bank/loan-options`)).text());
  const headline = (page: Page) => page.locator('[data-testid="preview-headline"]');
  const field = (page: Page, name: string) => page.locator(`#loan-form [data-field="${name}"]`);
  const pickBorrower = async (page: Page, id: string) => { await page.locator(`[data-borrower="${id}"] input[type="radio"]`).check(); };
  const fillLoan = async (page: Page, o: { amount: string; rate?: string; term?: number }) => {
    await page.fill('#loan-form [data-field="amount"] input', o.amount);
    if (o.rate !== undefined) await page.fill('#loan-form input[name="rate"]', o.rate);
    if (o.term !== undefined) await page.fill('#loan-form [data-field="term"] input[type="number"]', String(o.term));
  };

  beforeAll(async () => {
    app = await startApp();
    const { gameId } = await createGame(app.sql, { name: 'Занятие', seed: 7 });
    alphaId = (await addBank(app.sql, gameId, { name: 'Альфа', passwordHash: hashPassword('пароль') })).bankId;
    await addBank(app.sql, gameId, { name: 'Бета', passwordHash: hashPassword('пароль') });
    await startGame(app.sql, gameId);
  }, 180_000);
  afterAll(async () => { await app?.stop(); });

  test('вкладки «Кредиты» и «Облигации»; двадцать заёмщиков с рейтингом словом, ставкой и остатком спроса', async () => {
    const page = await app.newPage();
    await open(page);
    expect(await page.getByRole('tab').allInnerTexts()).toEqual(['Кредиты', 'Облигации']);
    expect(await page.locator('[data-borrower]').count()).toBe(20);
    const data = await options(page);
    for (const b of data.borrowers) {
      const text = await page.locator(`[data-borrower="${b.id}"]`).innerText();
      expect(text, b.id).toContain(b.name);
      expect(text, b.id).toContain(b.ratingWord);
      expect(text, b.id).toMatch(/ставка до [\d,]+%/i);
      expect(text, b.id).toMatch(/спрос ещё .*(млрд|млн|сумов)/i);
      // подсказка про лимит на одного заёмщика: сколько уже выдано и сколько ещё можно
      const hint = await page.locator(`[data-borrower="${b.id}"] [data-testid="limit-room"]`).innerText();
      expect(hint, b.id).toMatch(Number(b.exposure) > 0 ? /Уже выдано вами: .*(млрд|млн|сумов)/ : /Вы ему ещё не выдавали/);
      expect(hint, b.id).toMatch(Number(b.limitRoom) > 0 ? /до лимита ещё .*(млрд|млн|сумов)/ : /лимит исчерпан/);
    }
    expect(await page.innerText('main')).toMatch(/Стоимость ваших денег/);
    // пока заёмщик не выбран, формы нет
    expect(await page.locator('#loan-form').count()).toBe(0);
  });

  test('кредит предприятию: предпросмотр с фразой банка, оценка, график платежей, подтверждение, деньги уменьшились', async () => {
    const page = await app.newPage();
    await open(page);
    const cashBefore = await cash(page);
    const loansBefore = await loans();
    await pickBorrower(page, 'b01');
    await fillLoan(page, { amount: '10', rate: '18', term: 30 });
    await headline(page).waitFor();
    expect(await headline(page).innerText()).toMatch(/^Этот кредит принесёт банку примерно .* процентного дохода\. С учётом риска ожидаемая прибыль составляет /);
    const verdict = await page.locator('[data-testid="loan-verdict"]').innerText();
    expect(verdict).toMatch(/Выгодно|Есть риск|Невыгодно/);
    expect(await page.locator('#loan-form').innerText()).toContain('Платежи по этой операции');
    expect(await page.locator('#loan-form').innerText()).toContain('Как изменятся нормативы');
    await page.getByRole('button', { name: 'Подтвердить' }).click();
    await page.waitForSelector('text=Готово!');
    expect(await loans()).toBe(loansBefore + 1);
    const spent = cashBefore.minus(await cash(page));
    expect(spent.gt(D('9900000000')) && spent.lte(D('10000000000'))).toBe(true); // 10 млрд минус комиссия за выдачу
  });

  test('заёмщик D без залога по предельной ставке: «Невыгодно» и объяснение', async () => {
    const page = await app.newPage();
    await open(page);
    await pickBorrower(page, 'b18');
    await fillLoan(page, { amount: '5', term: 30 });
    await page.locator('#loan-form input[name="collateral"][value="none"]').check();
    await page.waitForSelector('[data-testid="loan-verdict"]');
    const verdict = page.locator('[data-testid="loan-verdict"]');
    await page.waitForFunction(() => /Невыгодно/.test(document.querySelector('[data-testid="loan-verdict"]')?.textContent ?? ''));
    expect(await verdict.innerText()).toMatch(/убыточен|слабый рейтинг/);
    expect(await verdict.getAttribute('class')).toContain('danger');
  });

  test('ставка выше предельной: отказ по-русски у поля ставки', async () => {
    const page = await app.newPage();
    await open(page);
    await pickBorrower(page, 'b05');
    await fillLoan(page, { amount: '5', rate: '99', term: 30 });
    await page.waitForSelector('#loan-form [data-field="rate"] [role="alert"]');
    expect(await field(page, 'rate').innerText()).toContain('Заёмщик не согласен платить больше');
    expect(await page.getByRole('button', { name: 'Подтвердить' }).count()).toBe(0);
  });

  test('сумма больше спроса заёмщика: отказ у поля суммы', async () => {
    const page = await app.newPage();
    await open(page);
    await pickBorrower(page, 'b18');
    await fillLoan(page, { amount: '250', term: 30 });
    await page.waitForSelector('#loan-form [data-field="amount"] [role="alert"]');
    expect(await field(page, 'amount').innerText()).toContain('Заёмщик хочет занять ещё не больше');
  });

  test('ставка: ползунок доходит до рыночной ставки заёмщика и связан с полем', async () => {
    const page = await app.newPage();
    await open(page);
    await pickBorrower(page, 'b05');
    const data = await options(page);
    const max = D(data.borrowers.find((b: { id: string }) => b.id === 'b05').maxRate).times(100);
    const range = page.locator('#loan-form input[type="range"][name="rate-slider"]');
    expect(Number(await range.getAttribute('max'))).toBeCloseTo(max.toNumber(), 5);
    expect(await field(page, 'rate').innerText()).toMatch(/не согласится платить больше [\d,]+%/);
    await range.fill('15');
    expect(await page.inputValue('#loan-form input[name="rate"]')).toBe('15');
  });

  test('обеспечение и виды кредита ограничены тем, что разрешено заёмщику', async () => {
    const page = await app.newPage();
    await open(page);
    await pickBorrower(page, 'b18'); // D: без залога или недвижимость
    const values = await page.locator('#loan-form input[name="collateral"]').evaluateAll((els: HTMLInputElement[]) => els.map((e) => e.value));
    expect(values.sort()).toEqual(['none', 'real_estate']);
    await pickBorrower(page, 'b03'); // ипотека: только недвижимость
    expect(await page.locator('#loan-form input[name="collateral"]').evaluateAll((els: HTMLInputElement[]) => els.map((e) => e.value))).toEqual(['real_estate']);
    const types = await page.locator('#loan-form select[name="loanType"] option').allInnerTexts();
    expect(types).toEqual(['Ипотека']);
  });

  test('облигации: покупка с предпросмотром и подтверждением, затем продажа лота', async () => {
    const page = await app.newPage();
    await open(page);
    await page.getByRole('tab', { name: 'Облигации' }).click();
    await page.waitForSelector('#bonds-buy');
    await page.fill('#bonds-buy [data-field="face"] input', '10');
    await page.fill('#bonds-buy [data-field="term"] input[type="number"]', '30');
    await page.locator('#bonds-buy [data-testid="preview-headline"]').waitFor();
    expect(await page.locator('#bonds-buy [data-testid="preview-headline"]').innerText()).toMatch(/^Вы купите государственные облигации номиналом 10 млрд сумов за /);
    await page.locator('#bonds-buy').getByRole('button', { name: 'Подтвердить' }).click();
    await page.waitForSelector('#bonds-buy >> text=Готово!');

    const lots = page.locator('#bonds-sell [data-lot]');
    await lots.first().waitFor();
    expect(await lots.count()).toBeGreaterThan(0);
    await lots.first().getByRole('button', { name: 'Продать' }).click();
    await page.fill('#bonds-sell [data-field="face"] input', '1');
    await page.locator('#bonds-sell [data-testid="preview-headline"]').waitFor();
    expect(await page.locator('#bonds-sell [data-testid="preview-headline"]').innerText()).toMatch(/^Вы продадите облигации номиналом 1 млрд сумов и получите /);
    await page.locator('#bonds-sell').getByRole('button', { name: 'Подтвердить' }).click();
    await page.waitForSelector('#bonds-sell >> text=Готово!');
  });

  test('облигаций нет: понятное пустое состояние без ошибки', async () => {
    const page = await app.newPage();
    await login(page, 'Альфа');
    await page.route('**/api/bank/loan-options', async (route: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      const res = await route.fetch();
      const body = JSON.parse(await res.text());
      body.bonds.lots = [];
      body.bonds.freeFace = '0.00';
      await route.fulfill({ response: res, body: JSON.stringify(body) });
    });
    await page.goto(`${app.url}/bank/lend`);
    await page.getByRole('tab', { name: 'Облигации' }).click();
    await page.waitForSelector('text=Облигаций нет');
    expect(await page.locator('[role="alert"]:not(next-route-announcer *)').count()).toBe(0);
  });

  test('на ширине 375 px нет горизонтальной прокрутки, в том числе с предпросмотром кредита', async () => {
    const page = await app.newPage({ width: 375, height: 800 });
    await open(page);
    await pickBorrower(page, 'b01');
    await fillLoan(page, { amount: '10', rate: '18', term: 30 });
    await headline(page).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });
});
