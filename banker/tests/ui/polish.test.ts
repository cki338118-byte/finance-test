import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BN, D } from '../../src/engine/money';
import { hashPassword } from '../../src/server/auth';
import { addBank, advanceToDay, commitOp, createGame, placeOrder, startGame, triggerEvent } from '../../src/server/service';
import { TEST_DATABASE_URL } from '../db/setup';
import { auditKeyboard, auditPage } from './audit';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
type Page = any; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Scene { name: string; path: string; ready: string; public?: boolean; act?: (page: Page) => Promise<void> }

const clickTabs = async (page: Page, names: string[]) => { for (const n of names) { await page.getByRole('tab', { name: n, exact: true }).click(); await page.waitForTimeout(150); } };

const SCENES: Scene[] = [
  { name: 'вход', path: '/', ready: 'input[name="team"]', public: true },
  { name: 'как это считается', path: '/rules', ready: 'h1', public: true },
  { name: 'главная', path: '/bank', ready: '[data-kpi]' },
  {
    name: 'привлечь деньги', path: '/bank/raise', ready: '[data-instrument]',
    act: async (p) => { await p.click('[data-instrument="deposit_corp"] button'); await p.fill('#raise-form input[inputmode="decimal"]', '12'); await p.waitForSelector('[data-testid="preview-headline"]'); },
  },
  {
    name: 'выдать кредит', path: '/bank/lend', ready: '[data-borrower]',
    act: async (p) => {
      await p.locator('[data-borrower="b05"] input[type="radio"]').check();
      await p.fill('#loan-form [data-field="amount"] input', '10');
      await p.waitForSelector('[data-testid="loan-verdict"]');
      await clickTabs(p, ['Облигации']);
      await p.waitForSelector('#bonds-buy');
    },
  },
  { name: 'межбанковский рынок', path: '/bank/market', ready: '[data-order]' },
  { name: 'календарь денег', path: '/bank/calendar', ready: '[data-testid="gap"]' },
  { name: 'риски', path: '/bank/risks', ready: '[data-risk]' },
  { name: 'сколько я зарабатываю', path: '/bank/earnings', ready: '[data-earnings]' },
  {
    name: 'финансы', path: '/bank/finance', ready: '[role="tab"]',
    act: async (p) => { await clickTabs(p, ['Предстоящие платежи', 'Нормативы', 'Штрафы', 'Кредитные риски', 'Разрывы']); await p.waitForSelector('[data-gap]'); },
  },
  { name: 'история', path: '/bank/history', ready: '[data-feed]' },
  { name: 'рейтинг', path: '/bank/rating', ready: '[data-rank-row]' },
  { name: 'справка', path: '/bank/help', ready: 'dl.glossary' },
];

maybe('адаптивность, тёмная тема, доступность и язык', () => {
  let app: App;

  const login = async (page: Page) => {
    await page.goto(app.url);
    await page.fill('input[name="team"]', 'Альфа');
    await page.fill('input[name="password"]', 'пароль');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/bank');
  };
  const open = async (page: Page, scene: Scene) => {
    await page.goto(`${app.url}${scene.path}`);
    await page.waitForSelector(scene.ready, { timeout: 20_000 });
    if (scene.act) await scene.act(page);
    await page.waitForTimeout(250);
  };

  beforeAll(async () => {
    app = await startApp();
    const { gameId } = await createGame(app.sql, { name: 'Занятие', seed: 12 });
    const alpha = (await addBank(app.sql, gameId, { name: 'Альфа', passwordHash: hashPassword('пароль') })).bankId;
    const beta = (await addBank(app.sql, gameId, { name: 'Бета', passwordHash: hashPassword('пароль') })).bankId;
    await startGame(app.sql, gameId);
    // немного жизни на экранах: операции, заявка на рынке, событие, пара закрытых дней
    for (const [i, input] of [
      { type: 'raise', instrument: 'deposit_corp', amount: BN(20), termDays: 30 },
      { type: 'loan', loanType: 'corporate', borrowerId: 'b02', amount: BN(15), rate: D('0.16'), termDays: 30, collateral: 'none', paymentMode: 'interest_day' },
      { type: 'bond_buy', termDays: 30, face: BN(10) },
    ].entries()) {
      const r = await commitOp(app.sql, { bankId: alpha, idempotencyKey: `key-polish-${i}-aaaa`, input: input as never });
      if (r.status === 'rejected') throw new Error(JSON.stringify(r.blockers));
    }
    await triggerEvent(app.sql, gameId, { type: 'rate_hike', deltaRate: D('0.01') });
    await advanceToDay(app.sql, gameId, 4);
    await placeOrder(app.sql, { bankId: beta, idempotencyKey: 'key-polish-order-1', side: 'offer', amount: BN(10), rate: D('0.16'), termDays: 5 });
    // кассовый разрыв у «Альфы» — чтобы проверить и красный блок календаря
    await app.sql`insert into banker.cash_flows (bank_id, due_day, kind, direction, amount, memo) values (${alpha}, 20, 'principal', 'out', ${BN(900).toFixed(2)}, 'Тестовый платёж')`;
  }, 240_000);
  afterAll(async () => { await app?.stop(); });

  const COMBOS = [
    { dark: false, width: 1280, label: 'светлая 1280' }, { dark: true, width: 1280, label: 'тёмная 1280' },
    { dark: false, width: 375, label: 'светлая 375' }, { dark: true, width: 375, label: 'тёмная 375' },
  ];

  describe.each(SCENES)('$name', (scene) => {
    test.each(COMBOS)('$label: нет прокрутки вбок, у всех элементов есть имя, контраст ≥ 4,5:1, нет технических слов и «undefined»', async ({ dark, width }) => {
      const page = await app.newPage({ width, height: 900, dark });
      if (!scene.public) await login(page);
      await open(page, scene);

      await auditPage(page, { allowAbbr: scene.path === '/rules' });
    });

    test('с клавиатуры: каждый элемент достижим по Tab и у него виден фокус', async () => {
      const page = await app.newPage({ width: 1280, height: 900 });
      if (!scene.public) await login(page);
      await open(page, scene);
      await auditKeyboard(page);
    });
  });
});
