import { beforeEach, describe, expect, test } from 'vitest';
import { BN, D } from '../src/engine/money';
import { openLiability } from '../src/engine/deals';
import { openLoan } from '../src/engine/assets';
import { addFlow } from '../src/engine/ledger';
import { calendarView, findGaps, forecastCash, gapMessage } from '../src/engine/calendar';
import { requiredReserves } from '../src/engine/reserves';
import type { BankState, GameContext } from '../src/engine/types';
import { makeBank, makeCtx, testConfig } from './helpers';

let ctx: GameContext;
let bank: BankState;
beforeEach(() => {
  ctx = makeCtx();
  bank = makeBank(ctx, { cash: BN(20) });
});

const loan = (amount: number, termDays: number) =>
  openLoan(bank, ctx, { borrowerId: 'br1', loanType: 'corporate', amount: BN(amount), rate: D('0.22'), termDays, collateral: 'none', paymentMode: 'at_maturity', rating: 'B' });
const manualFlow = (id: string, dueDay: number, direction: 'in' | 'out', amount: number) =>
  addFlow(bank, { id, bankId: bank.id, dealId: null, dueDay, kind: 'principal', direction, amount: BN(amount), status: 'scheduled', memo: 'тест', paidDay: null });

describe('прогноз денег', () => {
  test('пустой банк: прогноз без ошибок и без разрывов', () => {
    const empty = makeBank(ctx);
    const f = forecastCash(empty, ctx, 1, 30);
    expect(f).toHaveLength(30);
    expect(f.every((d) => d.closing.isZero() && !d.belowReserve)).toBe(true);
    expect(findGaps(f)).toEqual([]);
  });

  test('одна выплата 30 млрд при деньгах 20 млрд → разрыв 10 млрд в день выплаты', () => {
    manualFlow('f1', 21, 'out', 30);
    const gaps = findGaps(forecastCash(bank, ctx, 1, 30));
    expect(gaps).toHaveLength(1);
    expect(gaps[0].startDay).toBe(21);
    expect(gaps[0].endDay).toBe(30);
    expect(gaps[0].maxShortfall.eq(BN(10))).toBe(true);
  });

  test('поступление в тот же день гасит разрыв: считается нетто за день', () => {
    manualFlow('f1', 21, 'out', 30);
    manualFlow('f2', 21, 'in', 15);
    expect(findGaps(forecastCash(bank, ctx, 1, 30))).toEqual([]);
    const day21 = forecastCash(bank, ctx, 21, 21)[0];
    expect(day21.opening.eq(BN(20))).toBe(true);
    expect(day21.net.eq(BN(-15))).toBe(true);
    expect(day21.closing.eq(BN(5))).toBe(true);
  });

  test('поступление позже закрывает разрыв: период разрыва заканчивается', () => {
    manualFlow('f1', 21, 'out', 30);
    manualFlow('f2', 26, 'in', 40);
    const g = findGaps(forecastCash(bank, ctx, 1, 30));
    expect(g[0].startDay).toBe(21);
    expect(g[0].endDay).toBe(25);
    expect(g[0].shortfallByDay.map((x) => x.day)).toEqual([21, 22, 23, 24, 25]);
  });

  test('проведённые и отменённые потоки в прогноз не входят', () => {
    manualFlow('f1', 21, 'out', 30);
    bank.flows[0].status = 'cancelled';
    expect(findGaps(forecastCash(bank, ctx, 1, 30))).toEqual([]);
  });

  test('проценты в календаре берутся из условий сделки, а не из устаревшей суммы потока', () => {
    const d = openLiability(bank, ctx, { kind: 'deposit_corp', amount: BN(100), rate: D('0.16'), termDays: 21 });
    const stale = bank.flows.find((f) => f.dealId === d.id && f.kind === 'interest')!;
    stale.amount = D(1);
    const f25 = forecastCash(bank, ctx, 25, 25)[0];
    expect(f25.outflows[0].amount.toFixed(2)).toBe('920547945.21');
  });

  test('операционные расходы: ориентировочный платёж в последний день месяца', () => {
    const c = makeCtx({ config: testConfig({ opexAnnualRate: '0.025' }) });
    const b = makeBank(c, { cash: BN(365) });
    const f30 = forecastCash(b, c, 30, 30)[0];
    expect(f30.outflows).toHaveLength(1);
    expect(f30.outflows[0].kind).toBe('opex');
    expect(f30.outflows[0].amount.toFixed(2)).toBe('750000000.00');
  });

  test('обязательные резервы: 4% по сумовым и 7% по валютным депозитам; признак «ниже резерва»', () => {
    const b = makeBank(ctx);
    openLiability(b, ctx, { kind: 'deposit_retail', amount: BN(100), rate: D('0.16'), termDays: 30 });
    openLiability(b, ctx, { kind: 'deposit_corp', amount: BN(100), rate: D('0.16'), termDays: 30, fxUsd: D('8000000') });
    expect(requiredReserves(b, ctx).toFixed(2)).toBe('11000000000.00'); // 4 + 7 млрд
    const f = forecastCash(b, ctx, 1, 1)[0];
    expect(f.closing.eq(BN(200))).toBe(true);
    expect(f.belowReserve).toBe(false);
  });

  test('деньги ниже обязательного резерва помечаются в календаре', () => {
    openLiability(bank, ctx, { kind: 'deposit_retail', amount: BN(100), rate: D('0.16'), termDays: 30 });
    loan(117, 60); // остаётся 20 + 100 − 117 = 3 млрд при резерве 4 млрд
    expect(forecastCash(bank, ctx, 1, 1)[0].belowReserve).toBe(true);
  });
});

describe('предупреждение', () => {
  test('сообщение: «ОПАСНОСТЬ! 21-го числа вашему банку не хватит 50 млрд сумов для возврата депозита.»', () => {
    openLiability(bank, ctx, { kind: 'deposit_corp', amount: BN(100), rate: D('0.16'), termDays: 21 });
    loan(70, 60); // деньги: 20 + 100 − 70 = 50 млрд
    const gaps = findGaps(forecastCash(bank, ctx, 1, 30));
    expect(gaps[0].startDay).toBe(21);
    expect(gapMessage(gaps[0], ctx)).toBe('ОПАСНОСТЬ! 21-го числа вашему банку не хватит 50 млрд сумов для возврата депозита.');
  });
});

describe('режимы просмотра', () => {
  test('день / неделя / месяц / до конца игры', () => {
    expect(calendarView(bank, ctx, 'day', 5).days.map((d) => d.day)).toEqual([5]);
    expect(calendarView(bank, ctx, 'week', 5).days.map((d) => d.day)).toEqual([5, 6, 7, 8, 9, 10, 11]);
    const month = calendarView(bank, ctx, 'month', 12).days;
    expect(month[0].day).toBe(1);
    expect(month[month.length - 1].day).toBe(30);
    const game = calendarView(bank, ctx, 'game').days;
    expect(game[0].day).toBe(1);
    expect(game[game.length - 1].day).toBe(30);
  });

  test('разрывы в представлении считаются по всему календарю, а не только по видимому окну', () => {
    manualFlow('f1', 21, 'out', 30);
    expect(calendarView(bank, ctx, 'day', 1).gaps).toHaveLength(1);
  });
});
