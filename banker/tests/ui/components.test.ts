import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { TEST_DATABASE_URL } from '../db/setup';
import { startApp, type App } from './harness';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

maybe('общие компоненты (страница /dev/components)', () => {
  let app: App;
  let off: App;
  beforeAll(async () => {
    app = await startApp({ env: { BANKER_DEV_PAGES: '1' } });
    off = await startApp();
  });
  afterAll(async () => { await app?.stop(); await off?.stop(); });

  test('страница для проверки компонентов недоступна, если не включена явно', async () => {
    expect((await fetch(`${off.url}/dev/components`)).status).toBe(404);
    expect((await fetch(`${app.url}/dev/components`)).status).toBe(200);
  });

  test('HelpButton: открывает и закрывает пояснение по клику и по Esc, фокус возвращается', async () => {
    const page = await app.newPage();
    await page.goto(`${app.url}/dev/components`);
    const btn = page.locator('#help-demo button');
    const panel = page.locator('#help-demo [data-testid="help-panel"]');
    expect(await btn.innerText()).toContain('Что это значит?');
    expect(await btn.getAttribute('aria-expanded')).toBe('false');
    expect(await panel.count()).toBe(0);
    await btn.click();
    expect(await btn.getAttribute('aria-expanded')).toBe('true');
    expect(await panel.innerText()).toContain('Достаточность капитала');
    await btn.click();
    expect(await panel.count()).toBe(0);
    await btn.click();
    await page.keyboard.press('Escape');
    expect(await panel.count()).toBe(0);
    expect(await page.evaluate(() => document.activeElement?.textContent)).toContain('Что это значит?');
  });

  test('AmountField: «= 2,5 млрд сумов» для «2,5», ошибка для «abc», пустое поле без ошибки', async () => {
    const page = await app.newPage();
    await page.goto(`${app.url}/dev/components`);
    const input = page.locator('#amount-demo input');
    const hint = page.locator('#amount-demo [data-testid="amount-echo"]');
    await input.fill('2,5');
    expect(await hint.innerText()).toBe('= 2,5 млрд сумов');
    await input.fill('200');
    expect(await hint.innerText()).toBe('= 200 млрд сумов');
    await input.fill('0,05');
    expect(await hint.innerText()).toBe('= 50 млн сумов');
    await input.fill('abc');
    expect(await input.getAttribute('aria-invalid')).toBe('true');
    expect(await page.locator('#amount-demo [role="alert"]').innerText()).toMatch(/число|цифр/i);
    await input.fill('');
    expect(await page.locator('#amount-demo [role="alert"]').count()).toBe(0);
    expect(await input.getAttribute('aria-invalid')).not.toBe('true');
    await input.fill('1,2345');
    expect(await page.locator('#amount-demo [role="alert"]').innerText()).toMatch(/знак/i);
  });

  test('TermField: ползунок и поле связаны, значение не выходит за границы', async () => {
    const page = await app.newPage();
    await page.goto(`${app.url}/dev/components`);
    const num = page.locator('#term-demo input[type="number"]');
    const range = page.locator('#term-demo input[type="range"]');
    expect(await range.getAttribute('min')).toBe('7');
    expect(await range.getAttribute('max')).toBe('60');
    await num.fill('45');
    expect(await range.inputValue()).toBe('45');
    expect(await page.locator('#term-demo [data-testid="term-value"]').innerText()).toBe('45');
    await range.fill('21');
    expect(await num.inputValue()).toBe('21');
    await num.fill('500');
    await num.blur();
    expect(await num.inputValue()).toBe('60');
    expect(await page.locator('#term-demo [data-testid="term-text"]').innerText()).toBe('60 дней');
  });

  test('StatusBadge: значок и слово для трёх состояний (не только цвет)', async () => {
    const page = await app.newPage();
    await page.goto(`${app.url}/dev/components`);
    const texts = await page.locator('#status-demo [data-status]').allInnerTexts();
    expect(texts).toEqual(['✓ всё хорошо', '⚠ есть риск', '✕ нужно решение']);
    expect(await page.locator('#status-demo [data-status]').evaluateAll((els: Element[]) => els.map((e) => e.getAttribute('data-status')))).toEqual(['green', 'yellow', 'red']);
  });

  test('PreviewCard: условия дословно, до и после, платежи; кнопка блокируется при busy и при отказе', async () => {
    const page = await app.newPage();
    await page.goto(`${app.url}/dev/components`);
    const card = page.locator('#preview-demo');
    expect(await card.locator('[data-testid="preview-headline"]').innerText()).toContain('Вы привлечёте 200 млрд сумов на 30 дней под 18% годовых.');
    const text = await card.innerText();
    expect(text).toContain('Деньги');
    expect(text).toContain('Прибыль за месяц');
    expect(text).toMatch(/30-го числа/);
    expect(text).toContain('Нарушится норматив');
    const confirm = card.getByRole('button', { name: 'Подтвердить' });
    expect(await confirm.isDisabled()).toBe(false);
    await confirm.click();
    expect(await page.locator('[data-testid="confirm-count"]').innerText()).toBe('1');
    await page.check('[data-testid="busy-toggle"]');
    expect(await card.getByRole('button', { name: /Выполняю/ }).isDisabled()).toBe(true);
    await card.getByRole('button', { name: /Выполняю/ }).click({ force: true }).catch(() => {});
    expect(await page.locator('[data-testid="confirm-count"]').innerText()).toBe('1');
    await page.uncheck('[data-testid="busy-toggle"]');
    await card.getByRole('button', { name: 'Отмена' }).click();
    expect(await page.locator('[data-testid="cancel-count"]').innerText()).toBe('1');
    await page.check('[data-testid="refused-toggle"]');
    expect(await card.getByRole('button', { name: 'Подтвердить' }).isDisabled()).toBe(true);
    expect(await card.innerText()).toContain('Сегодня можно привлечь ещё не больше');
  });

  test('PreviewCard на ширине 375 px: «Что изменится» — читаемые строки «было → станет», без вертикальных обрубков чисел', async () => {
    const page = await app.newPage({ width: 375, height: 800 });
    await page.goto(`${app.url}/dev/components`);
    const items = page.locator('#preview-demo [data-testid="preview-changes"] li');
    expect(await items.count()).toBe(4);
    expect(await items.first().innerText()).toMatch(/^Деньги: было 100 млрд сумов → станет 300 млрд сумов$/);
    for (const box of await items.evaluateAll((els: Element[]) => els.map((e) => e.getBoundingClientRect()))) {
      expect(box.height).toBeLessThan(70); // одна-две строки, а не столбик из слов
      expect(box.width).toBeGreaterThan(250);
    }
  });

  test('KpiCard, Warnings, Tabs, Toast, Chart', async () => {
    const page = await app.newPage();
    await page.goto(`${app.url}/dev/components`);
    // карточка показателя: название, значение, состояние и кнопка пояснения
    const kpi = page.locator('#kpi-demo');
    expect(await kpi.innerText()).toContain('Свободные деньги');
    expect(await kpi.innerText()).toContain('2,959 млрд сумов');
    expect(await kpi.innerText()).toContain('✓ всё хорошо');
    expect(await kpi.getByRole('button', { name: /Что это значит/ }).count()).toBe(1);
    // предупреждения: значок и слово важности
    const warn = await page.locator('#warnings-demo').innerText();
    expect(warn).toContain('ОПАСНОСТЬ! 21-го числа');
    expect(await page.locator('#warnings-demo .alert.danger').count()).toBe(1);
    expect(await page.locator('#warnings-demo .alert.warn').count()).toBe(1);
    // вкладки: переключение кликом и стрелками, роли для чтения с экрана
    const tabs = page.locator('#tabs-demo [role="tab"]');
    expect(await tabs.count()).toBe(2);
    expect(await tabs.nth(0).getAttribute('aria-selected')).toBe('true');
    await tabs.nth(1).click();
    expect(await page.locator('#tabs-demo [data-testid="tab-body"]').innerText()).toBe('Облигации');
    await tabs.nth(1).press('ArrowLeft');
    expect(await page.locator('#tabs-demo [data-testid="tab-body"]').innerText()).toBe('Кредиты');
    // уведомление
    await page.click('#toast-demo button');
    expect(await page.locator('[role="status"]').innerText()).toContain('Готово!');
    // график остатков: отрицательные дни отмечены
    const svg = page.locator('#chart-demo svg[role="img"]');
    expect(await svg.getAttribute('aria-label')).toMatch(/не хватит|ниже нуля/);
    expect(await page.locator('#chart-demo [data-negative="true"]').count()).toBeGreaterThan(0);
  });

  test('на ширине 375 px страница компонентов не прокручивается вбок', async () => {
    const page = await app.newPage({ width: 375, height: 700 });
    await page.goto(`${app.url}/dev/components`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });
});
