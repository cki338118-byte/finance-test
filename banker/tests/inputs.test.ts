import { describe, expect, test } from 'vitest';
import {
  parseCancelInput, parseCommitInput, parseOperationInput, parseOrderInput, parsePreviewInput, parseTakeInput,
} from '../src/server/inputs';

const KEY = 'k-1234567890abcdef';
const ok = (r: { ok: boolean }) => expect(r.ok).toBe(true);
const bad = (r: { ok: boolean; message?: string }) => {
  expect(r.ok).toBe(false);
  expect(typeof (r as { message: string }).message).toBe('string');
  expect((r as { message: string }).message.length).toBeGreaterThan(5);
};

describe('операции: корректные примеры по всем видам', () => {
  const good: unknown[] = [
    { type: 'raise', instrument: 'deposit_corp', amount: '200000000000', termDays: 30 },
    { type: 'raise', instrument: 'deposit_retail', amount: '100000000000', termDays: 21, fx: true },
    { type: 'raise', instrument: 'current_account', amount: '50000000000' },
    { type: 'raise', instrument: 'bond_issue', amount: '80000000000', termDays: 30 },
    { type: 'repo', amount: '80000000000', termDays: 6 },
    { type: 'capital', amount: '10000000000' },
    { type: 'loan', loanType: 'corporate', borrowerId: 'b05', amount: '100000000000', rate: '0.22', termDays: 26, collateral: 'none', paymentMode: 'at_maturity' },
    { type: 'bond_buy', termDays: 60, face: '50000000000' },
    { type: 'bond_sell', lotId: '3f2b8a10-0000-4000-8000-000000000001', face: '10000000000' },
    { type: 'extend_deposit', dealId: '3f2b8a10-0000-4000-8000-000000000002', extraDays: 5, amount: '80000000000' },
    { type: 'accept_offer', offerId: '3f2b8a10-0000-4000-8000-000000000003' },
  ];
  test.each(good.map((g, i) => [i, g] as const))('пример %i разбирается', (_i, g) => {
    const r = parseOperationInput(g);
    ok(r);
    if (r.ok) expect(r.value.type).toBe((g as { type: string }).type);
  });

  test('суммы превращаются в Decimal, ставка — в долю', () => {
    const r = parseOperationInput(good[6]);
    expect(r.ok).toBe(true);
    if (r.ok && r.value.type === 'loan') {
      expect(r.value.amount.toFixed(0)).toBe('100000000000');
      expect(r.value.rate.toFixed(2)).toBe('0.22');
      expect(r.value.termDays).toBe(26);
    }
  });
});

describe('операции: враждебный и мусорный ввод — понятный отказ, без исключений', () => {
  const base = { type: 'raise', instrument: 'deposit_corp', amount: '100000000000', termDays: 30 };
  const cases: [string, unknown][] = [
    ['не объект', 'строка'], ['null', null], ['массив', [base]], ['число', 5], ['undefined', undefined], ['пустой объект', {}],
    ['неизвестный вид', { ...base, type: 'hack' }], ['вид не строкой', { ...base, type: 5 }],
    ['сумма числом', { ...base, amount: 100000000000 }], ['сумма отрицательная', { ...base, amount: '-5' }],
    ['сумма ноль', { ...base, amount: '0' }], ['сумма «абв»', { ...base, amount: 'абв' }], ['сумма с долями тийина', { ...base, amount: '1.005' }],
    ['сумма слишком большая', { ...base, amount: '1' + '0'.repeat(30) }], ['сумма в экспоненте', { ...base, amount: '1e20' }],
    ['срок дробный', { ...base, termDays: 1.5 }], ['срок строкой', { ...base, termDays: '30' }], ['срок отрицательный', { ...base, termDays: -3 }],
    ['срок огромный', { ...base, termDays: 100000 }], ['срок NaN', { ...base, termDays: Number.NaN }],
    ['лишнее поле bankId', { ...base, bankId: 'чужой' }], ['лишнее поле __proto__', JSON.parse('{"type":"capital","amount":"1000000","__proto__":{"x":1}}')],
    ['неизвестный инструмент', { ...base, instrument: 'free_money' }], ['fx не булево', { ...base, fx: 'yes' }],
    ['loan: ставка 100%', { type: 'loan', loanType: 'corporate', borrowerId: 'b05', amount: '1000000', rate: '1', termDays: 5, collateral: 'none', paymentMode: 'at_maturity' }],
    ['loan: ставка 0', { type: 'loan', loanType: 'corporate', borrowerId: 'b05', amount: '1000000', rate: '0', termDays: 5, collateral: 'none', paymentMode: 'at_maturity' }],
    ['loan: ставка числом', { type: 'loan', loanType: 'corporate', borrowerId: 'b05', amount: '1000000', rate: 0.2, termDays: 5, collateral: 'none', paymentMode: 'at_maturity' }],
    ['loan: режим платежей', { type: 'loan', loanType: 'corporate', borrowerId: 'b05', amount: '1000000', rate: '0.2', termDays: 5, collateral: 'none', paymentMode: 'whenever' }],
    ['loan: нет заёмщика', { type: 'loan', loanType: 'corporate', amount: '1000000', rate: '0.2', termDays: 5, collateral: 'none', paymentMode: 'at_maturity' }],
    ['id со служебными символами', { type: 'accept_offer', offerId: "x'; drop table banker.banks; --" }],
    ['id слишком длинный', { type: 'accept_offer', offerId: 'a'.repeat(200) }],
    ['id пустой', { type: 'accept_offer', offerId: '' }],
  ];
  test.each(cases)('%s', (_name, input) => bad(parseOperationInput(input)));
});

describe('обёртки запросов', () => {
  const raise = { type: 'raise', instrument: 'deposit_corp', amount: '100000000000', termDays: 30 };

  test('предпросмотр и подтверждение', () => {
    ok(parsePreviewInput({ input: raise }));
    ok(parseCommitInput({ input: raise, idempotencyKey: KEY }));
    ok(parseCommitInput({ input: raise, idempotencyKey: KEY, expectedHash: 'a'.repeat(64) }));
    bad(parseCommitInput({ input: raise }));
    bad(parseCommitInput({ input: raise, idempotencyKey: 'коротко' }));
    bad(parseCommitInput({ input: raise, idempotencyKey: KEY, expectedHash: 'не-хэш' }));
    bad(parseCommitInput({ input: raise, idempotencyKey: KEY, bankId: 'чужой' }));
    bad(parseCommitInput({ idempotencyKey: KEY }));
    bad(parsePreviewInput({ input: 5 }));
  });

  test('заявки на межбанке', () => {
    const r = parseOrderInput({ side: 'offer', amount: '10000000000', rate: '0.16', termDays: 5, idempotencyKey: KEY });
    ok(r);
    if (r.ok) { expect(r.value.side).toBe('offer'); expect(r.value.rate.toFixed(2)).toBe('0.16'); expect(r.value.idempotencyKey).toBe(KEY); }
    bad(parseOrderInput({ side: 'gift', amount: '1000000', rate: '0.16', termDays: 5, idempotencyKey: KEY }));
    bad(parseOrderInput({ side: 'offer', amount: '1000000', rate: '16', termDays: 5, idempotencyKey: KEY }));
    bad(parseOrderInput({ side: 'offer', amount: '1000000', rate: '0.16', termDays: 5 }));
    ok(parseTakeInput({ orderId: '3f2b8a10-0000-4000-8000-000000000009', amount: '5000000000', idempotencyKey: KEY }));
    bad(parseTakeInput({ orderId: '3f2b8a10-0000-4000-8000-000000000009', amount: 5, idempotencyKey: KEY }));
    ok(parseCancelInput({ orderId: '3f2b8a10-0000-4000-8000-000000000009' }));
    bad(parseCancelInput({ orderId: '' }));
    bad(parseCancelInput(null));
  });
});
