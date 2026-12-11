import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { applyOperation } from '../../src/engine/operations';
import { maxBorrowerRate } from '../../src/engine/assets';
import { BN, D } from '../../src/engine/money';
import { hashPassword } from '../../src/server/auth';
import { loadGame, saveBank } from '../../src/server/persistence';
import { addBank, advanceToDay, createGame, startGame } from '../../src/server/service';
import { makeBank } from '../helpers';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
type Page = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const zeroFine = { fine: { fixed: '0', pct: '0' } };
/** Настройки сценария из ТЗ: плоские ставки, без комиссий, расходов и штрафов — числа в тесте считаются руками. */
const SCENARIO_CONFIG = {
  opexAnnualRate: '0',
  rates: { depositRetail: [{ upToDays: 9999, rate: '0.16' }], depositCorp: [{ upToDays: 9999, rate: '0.16' }], violationPremium: '0', repo: '0.15', extensionPremium: '0.015', interbankRef: '0.16', interbankSpread: '0.01' },
  loanTypes: Object.fromEntries(['corporate', 'investment', 'small_business', 'consumer', 'mortgage'].map((k) => [k, { fee: '0' }])),
  norms: { reserve: zeroFine, car: zeroFine, lcr: zeroFine, nsfr: zeroFine, hqla: zeroFine, largeExposure: zeroFine },
};

maybe('календарь денег', () => {
  let app: App;
  let gameId: string;
  let scenarioBankId: string;

  const login = async (page: Page, team: string) => {
    await page.goto(app.url);
    await page.fill('input[name="team"]', team);
    await page.fill('input[name="password"]', 'пароль');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/bank');
    await page.goto(`${app.url}/bank/calendar`);
    await page.waitForSelector('[data-day]');
  };
  const calendar = async (page: Page, query = '') => JSON.parse(await (await page.request.get(`${app.url}/api/bank/calendar${query}`)).text());
  const dealCount = async () => (await app.sql`select count(*)::int as n from banker.deals where bank_id = ${scenarioBankId}`)[0].n as number;
  const option = (page: Page, kind: string) => page.locator(`[data-option="${kind}"]`);

  beforeAll(async () => {
    app = await startApp();
    ({ gameId } = await createGame(app.sql, { name: 'Занятие', seed: 9, config: SCENARIO_CONFIG }));
    await addBank(app.sql, gameId, { name: 'Здоровый', passwordHash: hashPassword('пароль') });
    // «Сценарий»: деньги 20 млрд, облигации 90 млрд; депозит 100 млрд на 21 день и кредит 100 млрд на 26 дней
    scenarioBankId = randomUUID();
    await app.sql`insert into banker.banks (id, game_id, name, password_hash, variant) values (${scenarioBankId}, ${gameId}, 'Сценарий', ${hashPassword('пароль')}, 0)`;
    const ctx = await loadGame(app.sql, gameId);
    ctx.status = 'running';
    const bank = makeBank(ctx, { id: scenarioBankId, name: 'Сценарий', cash: BN(20), bondsFace: BN(90), bondsTermDays: 60 });
    bank.gameId = gameId;
    const raise = applyOperation(bank, ctx, { type: 'raise', instrument: 'deposit_corp', amount: BN(100), termDays: 21 });
    if (!raise.ok) throw new Error(JSON.stringify(raise.blockers));
    const br = ctx.borrowers.find((b) => b.id === 'b05')!;
    const loan = applyOperation(bank, ctx, { type: 'loan', loanType: 'corporate', borrowerId: br.id, amount: BN(100), rate: maxBorrowerRate(br, ctx), termDays: 26, collateral: 'none', paymentMode: 'at_maturity' });
    if (!loan.ok) throw new Error(JSON.stringify(loan.blockers));
    // makeBank уже «слил» свои проводки из очереди записи — собираем очередь заново, чтобы в базу попало всё состояние банка
    bank.pending.entries = [...bank.entries];
    bank.pending.dealsNew = [...bank.deals];
    bank.pending.flowsNew = [...bank.flows];
    await saveBank(app.sql, bank);
    await startGame(app.sql, gameId);
  }, 180_000);
  afterAll(async () => { await app?.stop(); });

  test('переключатели «День / Неделя / Месяц / До конца игры» меняют число показанных дней', async () => {
    const page = await app.newPage();
    await login(page, 'Здоровый');
    expect(await page.getByRole('tab').allInnerTexts()).toEqual(['День', 'Неделя', 'Месяц', 'До конца игры']);
    expect(await page.getByRole('tab', { name: 'Месяц' }).getAttribute('aria-selected')).toBe('true');
    expect(await page.locator('[data-day]').count()).toBe(30);
    for (const [name, days] of [['День', 1], ['Неделя', 7], ['До конца игры', 30], ['Месяц', 30]] as const) {
      await page.getByRole('tab', { name }).click();
      await page.waitForFunction((n: number) => document.querySelectorAll('[data-day]').length === n, days);
    }
  });

  test('здоровый банк: «Разрывов не предвидится»; день без платежей показан нейтрально; есть график', async () => {
    const page = await app.newPage();
    await login(page, 'Здоровый');
    expect(await page.innerText('main')).toContain('Разрывов не предвидится');
    expect(await page.locator('[data-testid="gap"]').count()).toBe(0);
    const empty = page.locator('[data-day]', { hasText: 'Платежей нет' });
    expect(await empty.count()).toBeGreaterThan(0);
    expect(await empty.first().getAttribute('class')).not.toContain('danger');
    expect(await page.locator('svg[role="img"]').count()).toBe(1);
    expect(await page.locator('[data-negative="true"]').count()).toBe(0);
    // день без платежей — одна компактная строка, а не большая карточка
    const box = await empty.first().boundingBox();
    expect(box!.height).toBeLessThan(90);
  });

  test('сценарий из ТЗ: строки платежей со знаком, остаток на конец дня, график с красной зоной', async () => {
    const page = await app.newPage();
    await login(page, 'Сценарий');
    const day21 = await page.locator('[data-day="21"]').innerText();
    expect(day21).toContain('−100 млрд сумов — Возврат депозита предприятий');
    expect(day21).toMatch(/Остаток на конец дня: −80 млрд сумов/);
    expect(await page.locator('[data-day="21"]').getAttribute('class')).toContain('danger');
    expect(await page.locator('[data-day="26"]').innerText()).toContain('+100 млрд сумов — Возврат кредита заёмщиком');
    expect(await page.locator('[data-day="1"]').innerText()).toContain('сегодня');
    expect(await page.locator('svg[role="img"] .chart-negzone').count()).toBe(1);
    expect(await page.locator('svg[role="img"] [data-negative="true"]').count()).toBe(5);
  });

  test('красный блок «ОПАСНОСТЬ!» и пять вариантов решения: стоимость, ставка, «ориентировочно», «Самый дешёвый», совет без кнопки', async () => {
    const page = await app.newPage();
    await login(page, 'Сценарий');
    const gap = page.locator('[data-testid="gap"]');
    await gap.waitFor();
    expect(await gap.getAttribute('class')).toContain('danger');
    expect(await gap.innerText()).toContain('ОПАСНОСТЬ! 21-го числа вашему банку не хватит 80 млрд сумов для возврата депозита.');
    const kinds = await gap.locator('[data-option]').evaluateAll((els: Element[]) => els.map((e) => e.getAttribute('data-option')));
    expect(kinds).toEqual(['interbank', 'repo', 'sell_bonds', 'extend_deposit', 'cut_lending']);
    for (const kind of kinds) expect(await option(page, kind as string).innerText(), kind).toMatch(/Обойдётся примерно в .*(млн|млрд|сумов)/);
    expect(await option(page, 'interbank').innerText()).toContain('ориентировочно');
    expect(await option(page, 'repo').innerText()).toMatch(/15% годовых/);
    expect(await gap.getByText('Самый дешёвый').count()).toBe(1);
    expect(await option(page, 'extend_deposit').getByText('Самый дешёвый').count()).toBe(1);
    // совет «придержать деньги» — без кнопки операции
    expect(await option(page, 'cut_lending').getByRole('button').count()).toBe(0);
    expect(await option(page, 'cut_lending').innerText()).toContain('Только совет');
    // межбанк ведёт на рынок с готовой заявкой «Нужны деньги»
    const link = option(page, 'interbank').getByRole('link', { name: 'Разместить заявку на рынке' });
    expect(await link.getAttribute('href')).toMatch(/^\/bank\/market\?side=request&amount=80\.\d{1,3}&rate=[\d.]+&term=\d+$/);
  });

  test('«Выбрать» на продлении депозита открывает предпросмотр с готовыми параметрами и ничего не проводит без подтверждения', async () => {
    const page = await app.newPage();
    await login(page, 'Сценарий');
    const before = await dealCount();
    await option(page, 'extend_deposit').getByRole('button', { name: 'Выбрать' }).click();
    const headline = page.locator('[data-testid="preview-headline"]');
    await headline.waitFor();
    expect(await headline.innerText()).toMatch(/^Вы продлите 80,\d+ млрд сумов из депозита ещё на 5 дней — до 26-го числа/);
    expect(await dealCount()).toBe(before);
    expect((await calendar(page)).gaps).toHaveLength(1);
    await page.getByRole('button', { name: 'Отмена' }).click();
    await headline.waitFor({ state: 'detached' });
    expect(await dealCount()).toBe(before);
  });

  test('в день разрыва вариант проводится, и разрыв исчезает из календаря', async () => {
    await advanceToDay(app.sql, gameId, 21);
    const page = await app.newPage();
    await login(page, 'Сценарий');
    await page.locator('[data-testid="gap"]').waitFor();
    expect(await page.locator('[data-testid="gap"]').innerText()).toContain('21-го числа');
    await option(page, 'extend_deposit').getByRole('button', { name: 'Выбрать' }).click();
    await page.locator('[data-testid="preview-headline"]').waitFor();
    await page.getByRole('button', { name: 'Подтвердить' }).click();
    await page.waitForSelector('text=Готово!');
    expect((await calendar(page)).gaps).toHaveLength(0);
    await page.waitForFunction(() => document.body.innerText.includes('Разрывов не предвидится'), undefined, { timeout: 8000 });
    expect(await page.locator('[data-testid="gap"]').count()).toBe(0);
    expect(await page.locator('svg[role="img"] [data-negative="true"]').count()).toBe(0);
  });

  test('на ширине 375 px нет горизонтальной прокрутки', async () => {
    const page = await app.newPage({ width: 375, height: 800 });
    await login(page, 'Здоровый');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    // все четыре переключателя периода целиком видны на экране (раньше последний обрезался: «До ко…»)
    for (const box of await page.getByRole('tab').evaluateAll((els: Element[]) => els.map((e) => e.getBoundingClientRect()))) {
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(375);
    }
  });
});
