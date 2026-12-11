import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import Decimal from 'decimal.js';
import { BN, D } from '../../src/engine/money';
import { projectProfit } from '../../src/engine/pnl';
import { hashPassword } from '../../src/server/auth';
import { loadBank, loadGame, saveBank } from '../../src/server/persistence';
import { addBank, advanceToDay, createGame, placeOrder, startGame, verifyRoundBalance } from '../../src/server/service';
import { makeBank } from '../helpers';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
type Page = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const SHOTS = join(__dirname, '..', '..', '..', 'docs', 'screenshots');
/** Скриншоты пишутся в репозиторий только по просьбе: BANKER_SCREENSHOTS=1 npm run screenshots (иначе каждый прогон тестов менял бы файлы). */
const SHOOT = process.env.BANKER_SCREENSHOTS === '1';
const zeroFine = { fine: { fixed: '0', pct: '0' } };
/** Настройки сценария из ТЗ: плоские ставки, без комиссий, расходов и штрафов — итог можно сверить с прогнозом до копеек. */
const SCENARIO_CONFIG = {
  opexAnnualRate: '0',
  rates: { depositRetail: [{ upToDays: 9999, rate: '0.16' }], depositCorp: [{ upToDays: 9999, rate: '0.16' }], violationPremium: '0', repo: '0.15', extensionPremium: '0.015', interbankRef: '0.16', interbankSpread: '0.01' },
  loanTypes: Object.fromEntries(['corporate', 'investment', 'small_business', 'consumer', 'mortgage'].map((k) => [k, { fee: '0' }])),
  norms: { reserve: zeroFine, car: zeroFine, lcr: zeroFine, nsfr: zeroFine, hqla: zeroFine, largeExposure: zeroFine },
};

maybe('сквозной сценарий студента из ТЗ', () => {
  let app: App;
  let gameId: string;
  let alphaId: string;
  let page: Page;

  const shoot = async (name: { file: string; path: string; ready: string; act?: (p: Page) => Promise<void> }, fullPage = true) => {
    if (!SHOOT) return;
    for (const [dark, theme] of [[false, 'light'], [true, 'dark']] as const) {
      for (const width of [1280, 375]) {
        const p = await app.newPage({ width, height: width === 375 ? 800 : 900, dark });
        await login(p, 'Альфа');
        await p.goto(`${app.url}${name.path}`);
        await p.waitForSelector(name.ready, { timeout: 20_000 });
        if (name.act) await name.act(p);
        await p.waitForTimeout(400);
        await p.screenshot({ path: join(SHOTS, `${name.file}-${theme}-${width}.png`), fullPage });
      }
    }
  };
  const login = async (p: Page, team: string) => {
    await p.goto(app.url);
    await p.fill('input[name="team"]', team);
    await p.fill('input[name="password"]', 'пароль');
    await p.click('button[type="submit"]');
    await p.waitForURL('**/bank');
  };
  const json = async (p: Page, path: string) => JSON.parse(await (await p.request.get(`${app.url}${path}`)).text());

  beforeAll(async () => {
    if (SHOOT) mkdirSync(SHOTS, { recursive: true });
    app = await startApp();
    ({ gameId } = await createGame(app.sql, { name: 'Занятие', seed: 21, config: SCENARIO_CONFIG }));
    // «Альфа»: деньги 20 млрд и облигации 90 млрд, как в ТЗ
    alphaId = randomUUID();
    await app.sql`insert into banker.banks (id, game_id, name, password_hash, variant) values (${alphaId}, ${gameId}, 'Альфа', ${hashPassword('пароль')}, 0)`;
    const ctx = await loadGame(app.sql, gameId);
    const bank = makeBank(ctx, { id: alphaId, name: 'Альфа', cash: BN(20), bondsFace: BN(90), bondsTermDays: 60 });
    bank.gameId = gameId;
    bank.pending.entries = [...bank.entries];
    bank.pending.dealsNew = [...bank.deals];
    bank.pending.flowsNew = [...bank.flows];
    await saveBank(app.sql, bank);
    await addBank(app.sql, gameId, { name: 'Бета', passwordHash: hashPassword('пароль') });
    await startGame(app.sql, gameId);
    page = await app.newPage();
    await login(page, 'Альфа');
  }, 240_000);
  afterAll(async () => { await app?.stop(); });

  test('1–3. вход, депозит 100 млрд на 21 день и кредит 100 млрд на 26 дней — через экраны, с подтверждением', async () => {
    await page.goto(`${app.url}/bank/raise`);
    await page.waitForSelector('[data-instrument]');
    await page.click('[data-instrument="deposit_corp"] button');
    await page.fill('#raise-form input[inputmode="decimal"]', '100');
    await page.fill('#raise-form input[type="number"]', '21');
    await page.waitForFunction(() => /на 21 день/.test(document.querySelector('[data-testid="preview-headline"]')?.textContent ?? ''));
    expect(await page.locator('[data-testid="preview-headline"]').innerText()).toMatch(/^Вы привлечёте 100 млрд сумов на 21 день под 16% годовых\./);
    await shoot({
      file: '07-raise-preview', path: '/bank/raise', ready: '[data-instrument]',
      act: async (p) => {
        await p.click('[data-instrument="deposit_corp"] button');
        await p.fill('#raise-form input[inputmode="decimal"]', '100');
        await p.fill('#raise-form input[type="number"]', '21');
        await p.waitForFunction(() => /на 21 день/.test(document.querySelector('[data-testid="preview-headline"]')?.textContent ?? ''));
      },
    });
    await page.getByRole('button', { name: 'Подтвердить' }).click();
    await page.waitForSelector('text=Готово!');

    await page.goto(`${app.url}/bank/lend`);
    await page.waitForSelector('[data-borrower]');
    await page.locator('[data-borrower="b05"] input[type="radio"]').check();
    await page.fill('#loan-form [data-field="amount"] input', '100');
    await page.fill('#loan-form [data-field="term"] input[type="number"]', '26');
    await page.locator('#loan-form input[name="collateral"][value="none"]').check();
    await page.locator('#loan-form input[name="paymentMode"][value="at_maturity"]').check();
    await page.waitForFunction(() => /Возврат — 26-го числа/.test(document.querySelector('[data-testid="preview-headline"]')?.textContent ?? ''));
    await page.getByRole('button', { name: 'Подтвердить' }).click();
    await page.waitForSelector('text=Готово!');
  });

  test('4. в календаре — предупреждение «ОПАСНОСТЬ! 21-го числа…» и пять вариантов; самый дешёвый — продление депозита', async () => {
    await page.goto(`${app.url}/bank/calendar`);
    const gap = page.locator('[data-testid="gap"]');
    await gap.waitFor();
    expect(await gap.innerText()).toContain('ОПАСНОСТЬ! 21-го числа вашему банку не хватит 80 млрд сумов для возврата депозита.');
    expect(await gap.locator('[data-option]').count()).toBe(5);
    expect(await page.locator('[data-option="extend_deposit"]').getByText('Самый дешёвый').count()).toBe(1);
    await shoot({ file: '02-calendar-gap', path: '/bank/calendar', ready: '[data-testid="gap"]' });
  });

  test('5–7. в день 21 студент выбирает самый дешёвый вариант и подтверждает; к 30-му дню нет аварийного кредита; прибыль = прогноз − стоимость варианта', async () => {
    // прогноз прибыли до конца игры на день 1, после двух операций студента
    const ctx0 = await loadGame(app.sql, gameId);
    const projected = projectProfit(await loadBank(app.sql, alphaId), ctx0, ctx0.totalDays);

    await advanceToDay(app.sql, gameId, 21);
    await page.goto(`${app.url}/bank/calendar`);
    await page.locator('[data-testid="gap"]').waitFor();
    const calendar = await json(page, '/api/bank/calendar');
    const cheapest = calendar.gaps[0].options.find((o: { cheapest: boolean }) => o.cheapest);
    expect(cheapest.kind).toBe('extend_deposit');
    await page.locator('[data-option="extend_deposit"]').getByRole('button', { name: 'Выбрать' }).click();
    await page.locator('[data-testid="preview-headline"]').waitFor();
    await page.getByRole('button', { name: 'Подтвердить' }).click();
    await page.waitForSelector('text=Готово!');
    expect((await json(page, '/api/bank/calendar')).gaps).toHaveLength(0);

    await advanceToDay(app.sql, gameId, 31); // закрыты все 30 дней игры
    const emergency = await app.sql`select count(*)::int as n from banker.deals where bank_id = ${alphaId} and kind = 'emergency'`;
    expect(emergency[0].n).toBe(0);

    await page.goto(`${app.url}/bank/earnings`);
    await page.waitForSelector('[data-earnings]');
    const earnings = await json(page, '/api/bank/earnings');
    const expected = projected.minus(cheapest.cost);
    const diff = new Decimal(earnings.netProfit).minus(expected).abs();
    expect(diff.lt(D('50000000')), `прибыль ${earnings.netProfit}, ожидалось ${expected.toFixed(2)} (прогноз ${projected.toFixed(2)} − стоимость варианта ${cheapest.cost})`).toBe(true);
    expect(await page.locator('[data-total="net"]').innerText()).toContain('Чистая прибыль');
    // после закрытия последнего дня игрок видит «все дни пройдены», а не «Игра на паузе» (найдено при просмотре скриншотов)
    const banner = await page.locator('.banner').innerText();
    expect(banner).toContain('Все 30 дней игры пройдены');
    expect(banner).not.toContain('Игра на паузе');
    expect((await verifyRoundBalance(app.sql, gameId)).ok).toBe(true);
  });

  test.skipIf(!SHOOT)('8. скриншоты ключевых экранов: светлая и тёмная темы, 1280 и 375 px', async () => {
    // для живых экранов в игре «Бета» размещает заявку на рынке (день 31 — игра завершена, поэтому заявка пишется напрямую)
    const beta = (await app.sql`select id from banker.banks where game_id = ${gameId} and name = 'Бета'`)[0].id as string;
    await app.sql`insert into banker.market_orders (id, game_id, bank_id, side, amount, remaining, rate, term_days, created_day)
      values (${randomUUID()}, ${gameId}, ${beta}, 'offer', ${BN(10).toFixed(2)}, ${BN(10).toFixed(2)}, '0.16', 5, 30)`;
    const screens = [
      { file: '01-home', path: '/bank', ready: '[data-kpi]' },
      { file: '03-earnings', path: '/bank/earnings', ready: '[data-earnings]' },
      { file: '04-risks', path: '/bank/risks', ready: '[data-risk]' },
      { file: '05-finance', path: '/bank/finance', ready: '[role="tab"]', act: async (p: Page) => { await p.getByRole('tab', { name: 'Нормативы', exact: true }).click(); await p.waitForSelector('[data-norm]'); } },
      { file: '06-market', path: '/bank/market', ready: '[data-order]' },
      { file: '08-rating', path: '/bank/rating', ready: '[data-rank-row]' },
    ];
    for (const s of screens) await shoot(s);
    expect(screens.length).toBeGreaterThan(0);
  }, 240_000);
});
