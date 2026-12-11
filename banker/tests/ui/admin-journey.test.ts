import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { balanceSheet } from '../../src/engine/ledger';
import { D } from '../../src/engine/money';
import { formatSum } from '../../src/lib/format';
import { loadBank } from '../../src/server/persistence';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;
const ADMIN = 'teacher-pass-2026';
type Page = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const SHOTS = join(__dirname, '..', '..', '..', 'docs', 'screenshots');
/** Скриншоты пишутся в репозиторий только по просьбе: BANKER_SCREENSHOTS=1 npm run screenshots (иначе каждый прогон тестов менял бы файлы). */
const SHOOT = process.env.BANKER_SCREENSHOTS === '1';

maybe('сквозной сценарий занятия: преподаватель и две команды', () => {
  let app: App;
  let gameId = '';
  let teacher: Page;
  let alpha: Page;
  let beta: Page;
  const passwords: Record<string, string> = {};
  const problems: string[] = [];

  const watch = (page: Page) => {
    page.on('pageerror', (e: Error) => problems.push(`pageerror: ${e.message}`));
    page.on('console', (m: any) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`console: ${m.text()}`); });
    return page;
  };
  const json = async (p: Page, path: string) => JSON.parse(await (await p.request.get(`${app.url}${path}`)).text());
  const dialog = (p: Page) => p.getByRole('dialog');
  const bankId = async (name: string) => (await app.sql`select id from banker.banks where game_id = ${gameId} and name = ${name}`)[0].id as string;
  const dayOf = async () => (await app.sql`select current_day from banker.games where id = ${gameId}`)[0].current_day as number;
  const teamLogin = async (p: Page, team: string) => {
    await p.goto(app.url);
    await p.fill('input[name="team"]', team);
    await p.fill('input[name="password"]', passwords[team]);
    await p.click('button[type="submit"]');
    await p.waitForURL('**/bank');
  };
  const confirm = async (p: Page, label: string) => { await dialog(p).getByRole('button', { name: label, exact: true }).click(); };

  beforeAll(async () => {
    if (SHOOT) mkdirSync(SHOTS, { recursive: true });
    app = await startApp({ env: { ADMIN_PASSWORD: ADMIN } });
    teacher = watch(await app.newPage());
    alpha = watch(await app.newPage());
    beta = watch(await app.newPage());
  }, 240_000);
  afterAll(async () => { await app?.stop(); });

  test('1. преподаватель входит, создаёт игру «Занятие» с командами «Альфа» и «Бета», запоминает пароли и начинает игру', async () => {
    await teacher.goto(`${app.url}/admin/login`);
    await teacher.fill('input[name="password"]', ADMIN);
    await teacher.click('button[type="submit"]');
    await teacher.waitForURL('**/admin');
    await teacher.fill('input[name="name"]', 'Занятие');
    await teacher.fill('textarea[name="teams"]', 'Альфа\nБета');
    await teacher.getByRole('button', { name: 'Создать игру' }).click();
    const card = teacher.locator('[data-testid="passwords"]');
    await card.waitFor();
    for (const row of await card.locator('tbody tr').all()) passwords[(await row.locator('td').nth(0).innerText()).trim()] = (await row.locator('code').innerText()).trim();
    expect(Object.keys(passwords).sort()).toEqual(['Альфа', 'Бета']);
    const href = await card.getByRole('link', { name: 'Открыть игру' }).getAttribute('href');
    gameId = href!.split('/').pop()!;
    // Сценарий должен повторяться от запуска к запуску: зерно закреплено, а случайные проверки регулятора выключены
    // (их исход зависит от случайных номеров банков и иногда оставляет у «Альфы» разрыв, который нечем закрыть кнопкой).
    await app.sql`update banker.games set seed = 1, options = options || '{"autoInspection": false}'::jsonb where id = ${gameId}`;
    await card.getByRole('link', { name: 'Открыть игру' }).click();
    await teacher.waitForURL(`**/admin/games/${gameId}`);
    await teacher.getByRole('button', { name: 'Начать игру' }).click();
    await confirm(teacher, 'Начать игру');
    await teacher.waitForFunction(() => document.querySelector('[data-testid="game-header"]')?.textContent?.includes('Идёт'));
    expect(await dayOf()).toBe(1);
  });

  test('2. обе команды входят своими паролями и видят начало игры', async () => {
    await teamLogin(alpha, 'Альфа');
    await teamLogin(beta, 'Бета');
    for (const p of [alpha, beta]) await p.waitForFunction(() => document.querySelector('[data-testid="topbar"]')?.textContent?.includes('День 1 из 30'));
  });

  test('3. «Альфа» привлекает 100 млрд на 21 день и выдаёт кредит 100 млрд на 26 дней — через экраны, с подтверждением', async () => {
    await alpha.goto(`${app.url}/bank/raise`);
    await alpha.waitForSelector('[data-instrument]');
    await alpha.click('[data-instrument="deposit_corp"] button');
    await alpha.fill('#raise-form input[inputmode="decimal"]', '100');
    await alpha.fill('#raise-form input[type="number"]', '21');
    await alpha.waitForFunction(() => /на 21 день/.test(document.querySelector('[data-testid="preview-headline"]')?.textContent ?? ''));
    await alpha.getByRole('button', { name: 'Подтвердить' }).click();
    await alpha.waitForSelector('text=Готово!');

    await alpha.goto(`${app.url}/bank/lend`);
    await alpha.waitForSelector('[data-borrower]');
    await alpha.locator('[data-borrower="b05"] input[type="radio"]').check();
    await alpha.fill('#loan-form [data-field="amount"] input', '100');
    await alpha.fill('#loan-form [data-field="term"] input[type="number"]', '26');
    await alpha.locator('#loan-form input[name="collateral"][value="none"]').check();
    await alpha.locator('#loan-form input[name="paymentMode"][value="at_maturity"]').check();
    await alpha.waitForFunction(() => /Возврат — 26-го числа/.test(document.querySelector('[data-testid="preview-headline"]')?.textContent ?? ''));
    await alpha.getByRole('button', { name: 'Подтвердить' }).click();
    await alpha.waitForSelector('text=Готово!');
  });

  test('4. «Бета» размещает заявку на межбанковском рынке, «Альфа» её принимает', async () => {
    await beta.goto(`${app.url}/bank/market`);
    await beta.waitForSelector('#order-form');
    await beta.locator('#order-form input[name="side"][value="offer"]').check();
    await beta.fill('#order-form [data-field="amount"] input', '10');
    await beta.fill('#order-form input[name="rate"]', '16');
    await beta.fill('#order-form [data-field="term"] input[type="number"]', '5');
    const [placed] = await Promise.all([
      beta.waitForResponse((r: any) => r.url().includes('/api/market/place') && r.request().method() === 'POST'),
      beta.getByRole('button', { name: 'Разместить заявку' }).click(),
    ]);
    expect(placed.status()).toBe(200);
    const orderId = JSON.parse(await placed.text()).orderId as string;
    await alpha.goto(`${app.url}/bank/market`);
    const card = alpha.locator(`[data-order="${orderId}"]`);
    await card.waitFor({ timeout: 15_000 });
    const [taken] = await Promise.all([
      alpha.waitForResponse((r: any) => r.url().includes('/api/market/take') && r.request().method() === 'POST'),
      card.getByRole('button', { name: 'Принять' }).click(),
    ]);
    expect(taken.status()).toBe(200);
    expect((await app.sql`select count(*)::int as n from banker.deals where bank_id = ${await bankId('Альфа')} and kind = 'interbank_borrow' and (meta->>'opening') is null`)[0].n).toBe(1);
  });

  test('5. преподаватель меняет ставку РЕПО на 16% — «Альфа» видит новую ставку на экране «Привлечь деньги»', async () => {
    await teacher.goto(`${app.url}/admin/games/${gameId}/settings`);
    await teacher.waitForSelector('[data-setting="rates.repo"]');
    await teacher.fill('input[name="rates.repo"]', '16');
    await teacher.getByRole('button', { name: 'Сохранить изменения' }).click();
    await teacher.locator('[data-testid="save-result"][data-kind="ok"]').waitFor();
    await alpha.goto(`${app.url}/bank/raise`);
    await alpha.waitForFunction(() => document.querySelector('[data-instrument="repo"]')?.textContent?.includes('Банк заплатит 16% годовых'), undefined, { timeout: 25_000 });
  });

  test('6. «Повышение ставок +1%» — новость у обеих команд; «Крупный вкладчик» для «Беты» — она отклоняет предложение', async () => {
    await teacher.goto(`${app.url}/admin/games/${gameId}/events`);
    await teacher.waitForSelector('[data-event]');
    const hike = teacher.locator('[data-event="rate_hike"]');
    await hike.locator('input[name="deltaPercent"]').fill('1');
    await hike.getByRole('button', { name: 'Применить' }).click();
    await confirm(teacher, 'Применить');
    await hike.locator('[data-testid="event-result"]').waitFor();
    for (const p of [alpha, beta]) {
      const news = (await json(p, '/api/bank/news')).items.map((n: { text: string }) => n.text);
      expect(news.some((t: string) => t.includes('Ставки в экономике выросли на 1%'))).toBe(true);
    }

    const big = teacher.locator('[data-event="big_depositor"]');
    await big.locator('select[name="bankId"]').selectOption({ label: 'Бета' });
    await big.getByRole('button', { name: 'Применить' }).click();
    await confirm(teacher, 'Применить');
    await big.locator('[data-testid="event-result"]').waitFor();
    await beta.goto(`${app.url}/bank/raise`);
    const offer = beta.locator('[data-testid="offer"]');
    await offer.waitFor({ timeout: 15_000 });
    expect(await offer.innerText()).toContain('Крупный вкладчик готов внести 20 млрд сумов');
    await offer.getByRole('button', { name: 'Отклонить' }).click();
    await beta.waitForFunction(() => document.querySelectorAll('[data-testid="offer"]').length === 0, undefined, { timeout: 15_000 });
    expect((await json(beta, '/api/bank/instruments')).offers).toEqual([]);
    expect((await json(alpha, '/api/bank/instruments')).offers).toEqual([]);
  });

  test('7. «Перейти к дню 21»: двадцать дней закрываются порциями по три, прогресс виден; у «Альфы» в календаре разрыв — она закрывает его самым дешёвым вариантом', async () => {
    await teacher.goto(`${app.url}/admin/games/${gameId}`);
    await teacher.locator('[data-testid="game-header"]').waitFor();
    const batches: string[] = [];
    teacher.on('request', (r: any) => { if (r.method() === 'POST' && r.url().endsWith('/advance')) batches.push(r.postData() ?? ''); });
    await teacher.fill('input[name="targetDay"]', '21');
    await teacher.getByRole('button', { name: 'Перейти' }).click();
    expect(await dialog(teacher).innerText()).toContain('Закрыть дни с 1 по 20');
    await confirm(teacher, 'Перейти');
    await teacher.locator('[data-testid="progress"]').getByText('Закрыто дней: 20 из 20').waitFor({ timeout: 60_000 });
    expect(batches).toHaveLength(7); // двадцать дней по три за запрос
    expect(await dayOf()).toBe(21);

    await alpha.goto(`${app.url}/bank/calendar`);
    const gap = alpha.locator('[data-testid="gap"]').first();
    await gap.waitFor();
    expect(await gap.innerText()).toMatch(/ОПАСНОСТЬ! 21-го числа вашему банку не хватит 96,303 млрд сумов для возврата депозита/); // сценарий закреплён зерном и выключенными проверками, поэтому разрыв каждый раз один и тот же
    // «Альфа» закрывает разрывы по очереди, пока они есть; вариант выбирается кнопкой «Выбрать» на самой странице
    // (межбанковский кредит оформляется на странице рынка, поэтому берём самый дешёвый из выбираемых)
    for (let round = 0; round < 5; round++) {
      const calendar = await json(alpha, '/api/bank/calendar');
      if (calendar.gaps.length === 0) break;
      const first = alpha.locator('[data-testid="gap"]').first();
      const options = [...calendar.gaps[0].options].sort((a: { cost: string }, b: { cost: string }) => D(a.cost).comparedTo(b.cost));
      let chosen: { kind: string } | null = null;
      for (const o of options) {
        if (await first.locator(`[data-option="${o.kind}"]`).getByRole('button', { name: 'Выбрать' }).count()) { chosen = o; break; }
      }
      expect(chosen, 'ни один вариант закрытия разрыва нельзя выбрать кнопкой').not.toBeNull();
      await first.locator(`[data-option="${chosen!.kind}"]`).getByRole('button', { name: 'Выбрать' }).click();
      await alpha.locator('[data-testid="preview-headline"]').waitFor();
      await alpha.getByRole('button', { name: 'Подтвердить' }).click();
      await alpha.waitForSelector('text=Готово!');
      await alpha.goto(`${app.url}/bank/calendar`);
      await alpha.waitForSelector('[data-testid="gap"], [data-testid="no-gaps"], main');
    }
    expect((await json(alpha, '/api/bank/calendar')).gaps).toHaveLength(0);
  }, 180_000);

  test('8. «Перейти к дню 31» закрывает остальные дни; проверка баланса — «Всё сходится»', async () => {
    await teacher.goto(`${app.url}/admin/games/${gameId}`);
    await teacher.locator('[data-testid="game-header"]').waitFor();
    await teacher.fill('input[name="targetDay"]', '31');
    await teacher.getByRole('button', { name: 'Перейти' }).click();
    expect(await dialog(teacher).innerText()).toContain('Закрыть дни с 21 по 30');
    await confirm(teacher, 'Перейти');
    await teacher.locator('[data-testid="progress"]').getByText('Закрыто дней: 10 из 10').waitFor({ timeout: 60_000 });
    await teacher.getByText('Все 30 дней игры пройдены').waitFor();
    expect(await dayOf()).toBe(31);
    await teacher.getByRole('button', { name: 'Проверить баланс' }).click();
    await teacher.locator('[data-testid="balance-result"]').getByText('Всё сходится').waitFor();
  }, 180_000);

  test('9. «Закрыть раунд»: итоговый рейтинг на панели совпадает с рейтингом игрока и с прибылью по проводкам', async () => {
    await teacher.getByRole('button', { name: 'Закрыть раунд' }).click();
    await confirm(teacher, 'Закрыть раунд');
    const ranking = teacher.locator('[data-testid="ranking"]');
    await ranking.waitFor();
    const shown: { rank: string; text: string }[] = [];
    for (const row of await ranking.locator('tbody tr').all()) {
      shown.push({ rank: (await row.locator('td').nth(0).innerText()).trim(), text: (await row.innerText()).replace(/ /g, ' ') });
    }
    // места и порядок — те же, что видит игрок; банк без лицензии (пассивная команда за 30 дней) стоит внизу «вне зачёта» и без места
    const rating = (await json(alpha, '/api/rating')).rows as { rank: number | null; name: string; netProfit: string }[];
    expect(rating).toHaveLength(2);
    expect(shown.map((s) => s.rank)).toEqual(rating.map((r) => String(r.rank ?? '—')));
    expect(shown[0].rank).toBe('1');
    expect(rating.map((r) => r.name)).toEqual(shown.map((s) => s.text.split('\t')[1].split('\n')[0].trim()));
    for (const r of rating) {
      const bank = await loadBank(app.sql, await bankId(r.name));
      const ledgerProfit = balanceSheet(bank).profit;
      expect(D(r.netProfit).minus(ledgerProfit).abs().lt('0.01'), `${r.name}: рейтинг ${r.netProfit}, проводки ${ledgerProfit.toFixed(2)}`).toBe(true);
      expect(shown.find((s) => s.text.startsWith(`${r.rank ?? '—'}\t${r.name}`))?.text, r.name).toContain(formatSum(D(r.netProfit)).replace(/ /g, ' '));
    }
    expect((await app.sql`select status from banker.games where id = ${gameId}`)[0].status).toBe('finished');
    await alpha.goto(`${app.url}/bank/rating`);
    await alpha.waitForSelector('[data-rank-row]');
  });

  test('10. журнал содержит операции команд; в журнале настроек — ровно одна запись', async () => {
    await teacher.goto(`${app.url}/admin/games/${gameId}/journal`);
    await teacher.locator('select[name="bankId"]').waitFor();
    await teacher.locator('select[name="bankId"]').selectOption({ label: 'Альфа' });
    await teacher.locator('select[name="group"]').selectOption({ label: 'Операции игроков' });
    await teacher.getByRole('button', { name: 'Показать', exact: true }).click();
    await teacher.locator('[data-testid="journal-row"]').first().waitFor();
    const text = (await teacher.locator('[data-testid="journal-table"]').innerText()).replace(/ /g, ' ');
    for (const part of ['Привлечён депозит предприятий', 'Выдан кредит', 'Взят межбанковский кредит']) expect(text, part).toContain(part);
    expect((await app.sql`select count(*)::int as n from banker.settings_log where game_id = ${gameId}`)[0].n).toBe(1);
    await teacher.getByRole('tab', { name: 'Изменения настроек и события', exact: true }).click();
    await teacher.locator('[data-testid="feed-row"]').first().waitFor();
    const feed = (await teacher.locator('main').innerText()).replace(/ /g, ' ');
    expect(feed).toContain('РЕПО: ставка: 15% → 16%');
    expect(feed).toContain('Ставки в экономике выросли на 1% годовых');
    expect(feed).toContain('Банку «Бета» предложен вклад 20 млрд сумов');
  });

  test.skipIf(!SHOOT)('11. скриншоты страниц администратора: светлая и тёмная темы, 1280 и 375 px', async () => {
    const screens = [
      { file: 'admin-01-games', path: '/admin', ready: '[data-testid="game-row"]' },
      { file: 'admin-02-panel', path: `/admin/games/${gameId}`, ready: '[data-testid="bank-row"]' },
      { file: 'admin-03-settings', path: `/admin/games/${gameId}/settings`, ready: '[data-setting]' },
      { file: 'admin-04-events', path: `/admin/games/${gameId}/events`, ready: '[data-event]' },
      { file: 'admin-05-journal', path: `/admin/games/${gameId}/journal`, ready: '[data-testid="journal-row"]' },
    ];
    for (const s of screens) {
      for (const [dark, theme] of [[false, 'light'], [true, 'dark']] as const) {
        for (const width of [1280, 375]) {
          const p = await app.newPage({ width, height: width === 375 ? 800 : 900, dark });
          expect((await p.request.post(`${app.url}/api/admin/login`, { data: { password: ADMIN } })).status()).toBe(200);
          await p.goto(`${app.url}${s.path}`);
          await p.waitForSelector(s.ready, { timeout: 20_000 });
          await p.waitForTimeout(400);
          await p.screenshot({ path: join(SHOTS, `${s.file}-${theme}-${width}.png`), fullPage: true });
        }
      }
    }
  }, 300_000);

  test('в браузере не было ни одной необработанной ошибки', () => {
    expect(problems).toEqual([]);
  });
});
