import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BN, D } from '../../src/engine/money';
import { updateSettings } from '../../src/server/admin';
import { hashPassword } from '../../src/server/auth';
import { addBank, advanceToDay, closeDay, closeRound, commitOp, createGame, startGame, triggerEvent } from '../../src/server/service';
import { TEST_DATABASE_URL } from '../db/setup';
import { auditKeyboard, auditPage } from './audit';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const ADMIN = 'teacher-pass-2026';
type Page = any; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Scene { name: string; path: (ids: Ids) => string; ready: string; public?: boolean; act?: (page: Page, ids: Ids) => Promise<void>; skipKeyboard?: boolean }
interface Ids { game: string; finished: string }

const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true }).click();

const SCENES: Scene[] = [
  { name: 'вход администратора', path: () => '/admin/login', ready: 'input[name="password"]', public: true },
  { name: 'список игр', path: () => '/admin', ready: '[data-testid="game-row"]' },
  {
    name: 'список игр: ошибки формы', path: () => '/admin', ready: '[data-testid="game-row"]',
    act: async (p) => { await p.getByRole('button', { name: 'Создать игру' }).click(); await p.waitForSelector('#name-error'); },
  },
  {
    name: 'список игр: пароли новой игры', path: () => '/admin', ready: '[data-testid="game-row"]',
    act: async (p) => {
      await p.fill('input[name="name"]', 'Новая игра для проверки');
      await p.fill('textarea[name="teams"]', 'Дельта\nСигма');
      await p.getByRole('button', { name: 'Создать игру' }).click();
      await p.waitForSelector('[data-testid="passwords"]');
      await p.getByRole('button', { name: 'Скопировать всё' }).click();
    },
  },
  {
    name: 'список игр: демо-игра', path: () => '/admin', ready: '[data-testid="game-row"]',
    act: async (p) => { await p.getByRole('button', { name: 'Создать демо-игру' }).click(); await p.waitForSelector('[data-testid="demo-styles"]', { timeout: 40_000 }); },
  },
  { name: 'панель игры', path: (i) => `/admin/games/${i.game}`, ready: '[data-testid="bank-row"]' },
  {
    name: 'панель игры: окно подтверждения', path: (i) => `/admin/games/${i.game}`, ready: '[data-testid="bank-row"]', skipKeyboard: true,
    act: async (p) => { await p.getByRole('button', { name: 'Следующий день' }).click(); await p.getByRole('dialog').waitFor(); },
  },
  {
    name: 'панель игры: новый пароль, проверка баланса и ошибка перехода', path: (i) => `/admin/games/${i.game}`, ready: '[data-testid="bank-row"]',
    act: async (p) => {
      await p.locator('[data-testid="bank-row"]', { hasText: 'Бета' }).getByRole('button', { name: /Сменить пароль/ }).click();
      await p.getByRole('dialog').getByRole('button', { name: 'Сменить пароль', exact: true }).click();
      await p.waitForSelector('[data-testid="passwords"]');
      await p.getByRole('button', { name: 'Проверить баланс' }).click();
      await p.waitForSelector('[data-testid="balance-result"]');
      await p.fill('input[name="targetDay"]', '1');
      await p.getByRole('button', { name: 'Перейти' }).click();
      await p.waitForSelector('#targetDay-error');
    },
  },
  { name: 'панель игры: итоговый рейтинг', path: (i) => `/admin/games/${i.finished}`, ready: '[data-testid="ranking"]' },
  { name: 'настройки: ставки', path: (i) => `/admin/games/${i.game}/settings`, ready: '[data-setting]' },
  {
    name: 'настройки: ошибка и результат', path: (i) => `/admin/games/${i.game}/settings`, ready: '[data-setting]',
    act: async (p) => {
      const current = Number((await p.inputValue('input[name="rates.repo"]')).replace(',', '.'));
      await p.fill('input[name="rates.repo"]', 'abc');
      await p.getByRole('button', { name: 'Сохранить изменения' }).click();
      await p.waitForSelector('[data-testid="save-result"][data-kind="error"]');
      await p.fill('input[name="rates.repo"]', String(current + 1)); // каждый раз новое значение, иначе сохранять нечего
      await p.getByRole('button', { name: 'Сохранить изменения' }).click();
      await p.waitForSelector('[data-testid="save-result"][data-kind="ok"]');
      await p.getByRole('button', { name: 'Что это значит?' }).first().click();
    },
  },
  {
    name: 'настройки: нормативы', path: (i) => `/admin/games/${i.game}/settings`, ready: '[data-setting]',
    act: async (p) => { await tab(p, 'Нормативы и штрафы'); await p.waitForSelector('[data-setting="norms.largeExposure.mode"]'); },
  },
  {
    name: 'настройки: заёмщики', path: (i) => `/admin/games/${i.game}/settings`, ready: '[data-setting]',
    act: async (p) => { await tab(p, 'Заёмщики'); await p.waitForSelector('[data-borrower="b01"]'); },
  },
  {
    name: 'настройки: журнал изменений', path: (i) => `/admin/games/${i.game}/settings`, ready: '[data-setting]',
    act: async (p) => { await tab(p, 'Журнал изменений'); await p.waitForSelector('[data-testid="log-entry"]'); },
  },
  { name: 'события', path: (i) => `/admin/games/${i.game}/events`, ready: '[data-event]' },
  {
    name: 'события: ошибки и результат', path: (i) => `/admin/games/${i.game}/events`, ready: '[data-event]',
    act: async (p) => {
      await p.locator('[data-event="inspection"]').getByRole('button', { name: 'Применить' }).click();
      await p.waitForSelector('[id="inspection-bankIds-error"]');
      const h = p.locator('[data-event="rate_hike"]');
      await h.locator('input[name="deltaPercent"]').fill('1');
      await h.getByRole('button', { name: 'Применить' }).click();
      await p.getByRole('dialog').getByRole('button', { name: 'Применить', exact: true }).click();
      await h.locator('[data-testid="event-result"]').waitFor();
    },
  },
  { name: 'журнал', path: (i) => `/admin/games/${i.game}/journal`, ready: '[data-testid="journal-row"]' },
  {
    name: 'журнал: баланс и пустая выборка', path: (i) => `/admin/games/${i.game}/journal`, ready: '[data-testid="journal-row"]',
    act: async (p) => {
      await p.getByRole('button', { name: 'Проверить баланс всех банков' }).click();
      await p.waitForSelector('[data-testid="balance-result"]');
      await p.fill('input[name="text"]', 'нет-такого-слова');
      await p.getByRole('button', { name: 'Показать', exact: true }).click();
      await p.waitForSelector('[data-testid="journal-empty"]');
      await p.fill('input[name="fromDay"]', 'abc');
      await p.getByRole('button', { name: 'Показать', exact: true }).click();
      await p.waitForSelector('#fromDay-error');
    },
  },
  {
    name: 'журнал: лента изменений и событий', path: (i) => `/admin/games/${i.game}/journal`, ready: '[data-testid="journal-row"]',
    act: async (p) => { await tab(p, 'Изменения настроек и события'); await p.waitForSelector('[data-testid="feed-row"]'); },
  },
];

maybe('страницы администратора: доступность, язык и адаптивность', () => {
  let app: App;
  let ids: Ids;

  const open = async (page: Page, scene: Scene) => {
    if (!scene.public) expect((await page.request.post(`${app.url}/api/admin/login`, { data: { password: ADMIN } })).status()).toBe(200);
    await page.goto(`${app.url}${scene.path(ids)}`);
    await page.waitForSelector(scene.ready, { timeout: 20_000 });
    if (scene.act) await scene.act(page, ids);
    await page.waitForTimeout(250);
  };

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_PASSWORD: ADMIN } });
    const { gameId } = await createGame(app.sql, { name: 'Занятие', seed: 41 });
    const alpha = (await addBank(app.sql, gameId, { name: 'Альфа', passwordHash: hashPassword('пароль') })).bankId;
    await addBank(app.sql, gameId, { name: 'Бета', passwordHash: hashPassword('пароль') });
    await startGame(app.sql, gameId);
    for (const [i, input] of [
      { type: 'raise', instrument: 'deposit_corp', amount: BN(20), termDays: 30 },
      { type: 'loan', loanType: 'corporate', borrowerId: 'b02', amount: BN(15), rate: D('0.16'), termDays: 30, collateral: 'none', paymentMode: 'interest_day' },
    ].entries()) {
      const r = await commitOp(app.sql, { bankId: alpha, idempotencyKey: `key-admin-polish-${i}-aaaa`, input: input as never });
      if (r.status === 'rejected') throw new Error(JSON.stringify(r.blockers));
    }
    await updateSettings(app.sql, gameId, { 'norms.car.limit': '90' }, 'admin'); // нарушение у всех банков — штраф по проверке
    await triggerEvent(app.sql, gameId, { type: 'inspection', bankIds: [alpha] });
    await triggerEvent(app.sql, gameId, { type: 'rate_hike', deltaRate: D('0.01') });
    await updateSettings(app.sql, gameId, { 'norms.car.limit': '8', 'rates.repo': '17' }, 'admin');
    await advanceToDay(app.sql, gameId, 4);
    await app.sql`insert into banker.events (game_id, day, type, params) values (${gameId}, 3, 'borrower_default', ${app.sql.json({ type: 'borrower_default', borrowerId: 'b03', auto: true })})`;
    // кассовый разрыв у «Альфы» — красная строка в таблице банков
    await app.sql`insert into banker.cash_flows (bank_id, due_day, kind, direction, amount, memo) values (${alpha}, 6, 'principal', 'out', ${BN(900).toFixed(2)}, 'Тестовый платёж')`;
    // завершённая игра с рейтингом
    const { gameId: finished } = await createGame(app.sql, { name: 'Завершённая', seed: 42, totalDays: 5 });
    await addBank(app.sql, finished, { name: 'Омега', passwordHash: hashPassword('пароль') });
    await addBank(app.sql, finished, { name: 'Ромашка', passwordHash: hashPassword('пароль') });
    await startGame(app.sql, finished);
    for (let d = 1; d <= 5; d++) await closeDay(app.sql, finished);
    await closeRound(app.sql, finished);
    ids = { game: gameId, finished };
  }, 240_000);
  afterAll(async () => { await app?.stop(); });

  const COMBOS = [
    { dark: false, width: 1280, label: 'светлая 1280' }, { dark: true, width: 1280, label: 'тёмная 1280' },
    { dark: false, width: 375, label: 'светлая 375' }, { dark: true, width: 375, label: 'тёмная 375' },
  ];

  describe.each(SCENES)('$name', (scene) => {
    test.each(COMBOS)('$label: нет прокрутки вбок, у всех элементов есть имя, контраст ≥ 4,5:1, нет технических слов и «undefined»', async ({ dark, width }) => {
      const page = await app.newPage({ width, height: 900, dark });
      await open(page, scene);
      await auditPage(page);
    });

    test.skipIf(scene.skipKeyboard)('с клавиатуры: каждый элемент достижим по Tab и у него виден фокус', async () => {
      const page = await app.newPage({ width: 1280, height: 900 });
      await open(page, scene);
      await auditKeyboard(page);
    });
  });
});
