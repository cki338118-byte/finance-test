import { beforeEach, describe, expect, test } from 'vitest';
import { BN, D } from '../src/engine/money';
import { defaultConfig } from '../src/engine/config';
import { maxBorrowerRate } from '../src/engine/assets';
import { closeDayForGame } from '../src/engine/day';
import { balanceSheet } from '../src/engine/ledger';
import { applyOperation } from '../src/engine/operations';
import { openLiability } from '../src/engine/deals';
import { createInitialBank, defaultBorrowers } from '../src/engine/seed';
import { parseOperationInput, serializeOperationInput } from '../src/server/inputs';
import { buildCalendar, buildEarnings, buildFinance, buildHistory, buildRating, buildRisks } from '../src/server/views';
import type { BankState, GameContext, OperationInput } from '../src/engine/types';
import { makeBank, makeCtx, testConfig } from './helpers';

const zeroFine = { fine: { fixed: '0', pct: '0' } };
const noFines = { reserve: zeroFine, car: zeroFine, lcr: zeroFine, nsfr: zeroFine, hqla: zeroFine, largeExposure: zeroFine };

/** Сценарий из ТЗ: деньги 20 млрд, облигации 90 млрд; депозит 100 млрд на 21 день и кредит 100 млрд на 26 дней. */
function scenario(): { bank: BankState; ctx: GameContext } {
  const ctx = makeCtx({
    borrowers: defaultBorrowers(),
    config: testConfig({ norms: noFines, rates: { depositCorp: [{ upToDays: 9999, rate: '0.16' }], repo: '0.15', extensionPremium: '0.015', interbankRef: '0.16', interbankSpread: '0.01' } }),
  });
  const bank = makeBank(ctx, { id: 'b1', name: 'Альфа', cash: BN(20), bondsFace: BN(90), bondsTermDays: 60 });
  expect(applyOperation(bank, ctx, { type: 'raise', instrument: 'deposit_corp', amount: BN(100), termDays: 21 }).ok).toBe(true);
  const br = ctx.borrowers.find((b) => b.id === 'b05')!;
  expect(applyOperation(bank, ctx, { type: 'loan', loanType: 'corporate', borrowerId: br.id, amount: BN(100), rate: maxBorrowerRate(br, ctx), termDays: 26, collateral: 'none', paymentMode: 'at_maturity' }).ok).toBe(true);
  return { bank, ctx };
}

let ctx: GameContext;
let bank: BankState;
beforeEach(() => {
  ctx = makeCtx({ config: defaultConfig(), borrowers: defaultBorrowers() });
  bank = createInitialBank(ctx, { id: 'b1', name: 'Альфа', variant: 0 });
});

describe('разворот входа операции в JSON (для готовых параметров вариантов решения)', () => {
  const inputs: OperationInput[] = [
    { type: 'raise', instrument: 'deposit_corp', amount: BN(200), termDays: 30 },
    { type: 'raise', instrument: 'current_account', amount: BN(50) },
    { type: 'repo', amount: BN('80.5'), termDays: 6 },
    { type: 'capital', amount: BN(10) },
    { type: 'loan', loanType: 'corporate', borrowerId: 'b05', amount: BN(100), rate: D('0.225'), termDays: 26, collateral: 'none', paymentMode: 'interest_day' },
    { type: 'bond_buy', termDays: 60, face: BN(50) },
    { type: 'bond_sell', lotId: 'lot-1', face: BN(10) },
    { type: 'extend_deposit', dealId: 'deal-1', extraDays: 5, amount: BN(80) },
    { type: 'accept_offer', offerId: 'offer-1' },
  ];
  test.each(inputs.map((i) => [i.type, i] as const))('%s: serialize → parse возвращает то же', (_t, input) => {
    const json = JSON.parse(JSON.stringify(serializeOperationInput(input)));
    const back = parseOperationInput(json);
    expect(back.ok).toBe(true);
    if (back.ok) expect(JSON.parse(JSON.stringify(back.value))).toEqual(JSON.parse(JSON.stringify(input)));
  });
});

describe('календарь денег', () => {
  test('месяц: 30 дней, остатки сходятся с суммами строк, подписи со знаком', () => {
    const c = buildCalendar(bank, ctx, 'month', 1);
    expect(c.days).toHaveLength(30);
    expect(c.today).toBe(1);
    expect(c.totalDays).toBe(30);
    let prev = D(c.days[0].opening);
    for (const d of c.days) {
      expect(D(d.opening).eq(prev)).toBe(true);
      const net = d.lines.reduce((s, l) => s.plus(l.direction === 'in' ? l.amount : D(l.amount).neg()), D(0));
      expect(net.toFixed(2)).toBe(D(d.net).toFixed(2));
      expect(D(d.closing).toFixed(2)).toBe(D(d.opening).plus(d.net).toFixed(2));
      prev = D(d.closing);
      for (const l of d.lines) expect(l.text.startsWith(l.direction === 'in' ? '+' : '−')).toBe(true);
    }
    expect(c.series[0].day).toBe(1);
    expect(c.series[c.series.length - 1].day).toBe(30);
    expect(c.gaps).toEqual([]);
  });

  test('режимы: день, неделя, месяц, до конца игры', () => {
    expect(buildCalendar(bank, ctx, 'day', 5).days.map((d) => d.day)).toEqual([5]);
    expect(buildCalendar(bank, ctx, 'week', 5).days.map((d) => d.day)).toEqual([5, 6, 7, 8, 9, 10, 11]);
    expect(buildCalendar(bank, ctx, 'game', 1).days).toHaveLength(30);
    expect(buildCalendar(bank, ctx, 'month', 1).days[0].dayLabel).toBe('1-го числа');
  });

  test('сценарий ТЗ: один разрыв 21-го с точным сообщением и пятью вариантами; самый дешёвый — продление', () => {
    const s = scenario();
    const c = buildCalendar(s.bank, s.ctx, 'month', 1);
    expect(c.gaps).toHaveLength(1);
    const g = c.gaps[0];
    expect(g.startDay).toBe(21);
    expect(g.message).toBe('ОПАСНОСТЬ! 21-го числа вашему банку не хватит 80 млрд сумов для возврата депозита.');
    expect(g.repayDay).toBe(26);
    expect(g.options.map((o) => o.kind)).toEqual(['interbank', 'repo', 'sell_bonds', 'extend_deposit', 'cut_lending']);
    expect(g.options.filter((o) => o.cheapest).map((o) => o.kind)).toEqual(['extend_deposit']);
    const ext = g.options.find((o) => o.kind === 'extend_deposit')!;
    expect(ext.executeLabel).toBe('21-го числа');
    expect(ext.input).toMatchObject({ type: 'extend_deposit', extraDays: 5 });
    expect(typeof (ext.input as { amount: unknown }).amount).toBe('string');
    expect(parseOperationInput(ext.input).ok).toBe(true);
    const ib = g.options.find((o) => o.kind === 'interbank')!;
    expect(ib.input).toBeNull();
    expect(ib.marketRequest).toBeDefined();
    expect(ib.approximate).toBe(true);
    const cut = g.options.find((o) => o.kind === 'cut_lending')!;
    expect(cut.input).toBeNull();
    expect(cut.executable).toBe(false);
    expect(ext.explain).toContain('21-го числа');
    // остаток в день разрыва отрицательный и помечен на графике
    expect(D(c.days.find((d) => d.day === 21)!.closing).lt(0)).toBe(true);
    expect(c.series.some((p) => D(p.closing).lt(0))).toBe(true);
  });
});

describe('риски', () => {
  test('пять рисков: уровень словом, ущерб, причина, способы решения со ссылками на экраны', () => {
    const r = buildRisks(bank, ctx);
    expect(r.risks.map((x) => x.key)).toEqual(['liquidity', 'credit', 'interest', 'fx', 'concentration']);
    for (const x of r.risks) {
      expect(['низкий', 'средний', 'высокий']).toContain(x.levelWord);
      expect(x.cause.length).toBeGreaterThan(10);
      expect(x.solutions.length).toBeGreaterThan(0);
      for (const s of x.solutions) expect(s.href === null || s.href.startsWith('/bank/')).toBe(true);
    }
  });

  test('с разрывом ликвидность «высокий» и ведёт к календарю и рынку', () => {
    const s = scenario();
    const liq = buildRisks(s.bank, s.ctx).risks.find((x) => x.key === 'liquidity')!;
    expect(liq.level).toBe('high');
    expect(liq.levelWord).toBe('высокий');
    expect(liq.solutions.map((x) => x.href)).toEqual(expect.arrayContaining(['/bank/market', '/bank/calendar']));
  });
});

describe('сколько я зарабатываю', () => {
  test('первый день: данных мало — показатели годовой доходности не показываются', () => {
    const e = buildEarnings(bank, ctx);
    expect(e.enoughData).toBe(false);
    expect(e.roa).toBeNull();
    expect(e.income.map((x) => x.key)).toEqual(['loan_interest', 'bond_income', 'interbank_income', 'fees', 'fx']);
    expect(e.expenses.map((x) => x.key)).toEqual(['deposit_interest', 'interbank_interest', 'bond_interest', 'repo_cost', 'emergency_cost', 'opex', 'credit_losses', 'fines']);
    expect(e.todayText).toContain('За сегодня банк');
  });

  test('после десяти дней: прибыль положительная, доходы начислены, но не все получены деньгами', () => {
    const banks = [bank];
    for (let day = 1; day <= 10; day++) { ctx.day = day; closeDayForGame(banks, ctx); }
    ctx.day = 11;
    const e = buildEarnings(bank, ctx);
    expect(e.enoughData).toBe(true);
    expect(D(e.netProfit).gt(0)).toBe(true);
    expect(D(e.netProfit).toFixed(2)).toBe(balanceSheet(bank).profit.toFixed(2));
    const loans = e.income.find((x) => x.key === 'loan_interest')!;
    expect(D(loans.accruedUnpaid).gt(0)).toBe(true);
    expect(D(loans.expected).gt(0)).toBe(true);
    expect(e.roa).not.toBeNull();
    expect(['green', 'yellow', 'red']).toContain(e.traffic);
  });
});

describe('финансы и риски: сводка', () => {
  test('шесть нормативов простыми словами со светофором; обязательства, кредиты и платежи', () => {
    const f = buildFinance(bank, ctx);
    expect(f.norms.map((n) => n.key)).toEqual(['reserve', 'car', 'lcr', 'nsfr', 'hqla', 'large_exposure']);
    for (const n of f.norms) {
      expect(n.valueText.length).toBeGreaterThan(15);
      expect(n.valueText).not.toMatch(/undefined|NaN|null/);
      expect(n.help).toBe(n.key);
      expect(['green', 'yellow', 'red']).toContain(n.status);
    }
    expect(f.norms.find((n) => n.key === 'car')!.valueText).toContain('нужно не меньше 12%');
    expect(f.loans).toHaveLength(18);
    expect(f.loans[0].borrowerName.length).toBeGreaterThan(2);
    expect(f.obligations.length).toBeGreaterThan(10);
    expect(f.obligations.every((o) => o.title.length > 3 && D(o.amount).gt(0))).toBe(true);
    expect(f.payments.length).toBeGreaterThan(5);
    expect(f.fines).toEqual([]);
    expect(f.totalFines).toBe('0.00');
  });

  test('после дня с нарушением во вкладке штрафов появляется запись с причиной', () => {
    const c = makeCtx({ borrowers: defaultBorrowers(), config: testConfig() });
    const b = makeBank(c, { id: 'b2', name: 'Бета', cash: BN(30) });
    openLiability(b, c, { kind: 'deposit_retail', amount: BN(1000), rate: D('0.16'), termDays: 60 });
    applyOperation(b, c, { type: 'loan', loanType: 'corporate', borrowerId: 'b01', amount: BN(30), rate: D('0.18'), termDays: 30, collateral: 'none', paymentMode: 'at_maturity' });
    closeDayForGame([b], c);
    const f = buildFinance(b, c);
    expect(f.fines.length).toBeGreaterThan(0);
    expect(f.fines[0].reason.length).toBeGreaterThan(10);
    expect(D(f.totalFines).gt(0)).toBe(true);
    expect(f.norms.some((n) => n.status === 'red' && D(n.finePerDay).gt(0))).toBe(true);
  });
});

describe('история', () => {
  test('операции игрока по-человечески, без технических записей, новые сверху', () => {
    applyOperation(bank, ctx, { type: 'raise', instrument: 'deposit_corp', amount: BN(10), termDays: 30 });
    ctx.day = 2;
    closeDayForGame([bank], ctx);
    ctx.day = 3;
    applyOperation(bank, ctx, { type: 'capital', amount: BN(5) });
    const h = buildHistory(bank, ctx, 50);
    const titles = h.items.map((i) => i.title);
    expect(titles.some((t) => t.includes('Привлечено: депозит предприятий'))).toBe(true);
    expect(titles.some((t) => t.includes('Взнос акционеров'))).toBe(true);
    expect(titles.every((t) => !/accrual|ACCRUED|дебет|Начислены проценты/i.test(t))).toBe(true);
    const days = h.items.map((i) => i.day);
    expect([...days].sort((a, b) => b - a)).toEqual(days);
    const raise = h.items.find((i) => i.title.includes('Привлечено: депозит предприятий') && i.day === 1)!;
    expect(raise.cash).toBe(BN(10).toFixed(2));
  });

  test('стартовые сделки банка в историю не попадают (это не операции игрока); ограничение по количеству работает', () => {
    expect(buildHistory(bank, ctx, 50).items).toEqual([]);
    for (let i = 0; i < 4; i++) applyOperation(bank, ctx, { type: 'raise', instrument: 'deposit_retail', amount: BN(1 + i), termDays: 30 });
    expect(buildHistory(bank, ctx, 3).items).toHaveLength(3);
    expect(buildHistory(bank, ctx, 50).items).toHaveLength(4);
  });
});

describe('рейтинг', () => {
  const rows = [
    { bankId: 'a', name: 'Альфа', netProfit: D('5000000000'), status: 'active' as const },
    { bankId: 'b', name: 'Бета', netProfit: D('7000000000'), status: 'active' as const },
    { bankId: 'c', name: 'Гамма', netProfit: D('9000000000'), status: 'revoked' as const },
  ];
  test('места по прибыли, банк без лицензии внизу «вне зачёта», свой банк помечен', () => {
    const r = buildRating(rows, 'a');
    expect(r.rows.map((x) => [x.name, x.rank])).toEqual([['Бета', 1], ['Альфа', 2], ['Гамма', null]]);
    expect(r.rows.find((x) => x.name === 'Альфа')!.mine).toBe(true);
    expect(r.rows.find((x) => x.name === 'Гамма')!.note).toBe('вне зачёта: лицензия отозвана');
    expect(Object.keys(r.rows[0]).sort()).toEqual(['mine', 'name', 'netProfit', 'note', 'rank']);
    expect(r.myRank).toBe(2);
  });
});
