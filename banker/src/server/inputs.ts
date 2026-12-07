import type Decimal from 'decimal.js';
import { D, parseAmount } from '../engine/money';
import type { OperationInput } from '../engine/types';

/**
 * Строгий разбор входных данных API. Деньги приходят строками в сумах, ставки — строками-долями («0.22»).
 * Любое отклонение от формата (лишние поля, не те типы, мусор) — понятный русский отказ, а не исключение.
 */
export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

const fail = <T>(message: string): Parsed<T> => ({ ok: false, message });
const good = <T>(value: T): Parsed<T> => ({ ok: true, value });

export type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const KEY = /^[A-Za-z0-9_-]{8,100}$/;
const HASH = /^[0-9a-f]{64}$/;

class Bad extends Error {}
export const bad = (m: string): never => { throw new Bad(m); };

export function only(o: Obj, allowed: string[]): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) bad(`Лишнее или неизвестное поле «${k}».`);
}
function id(o: Obj, k: string): string {
  const v = o[k];
  if (typeof v !== 'string' || !ID.test(v)) return bad(`Поле «${k}» должно быть коротким идентификатором.`);
  return v;
}
function oneOf<T extends string>(o: Obj, k: string, list: readonly T[]): T {
  const v = o[k];
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) return bad(`Поле «${k}» должно быть одним из: ${list.join(', ')}.`);
  return v as T;
}
function money(o: Obj, k: string): Decimal {
  const v = o[k];
  if (typeof v !== 'string') return bad(`Поле «${k}» — сумма в сумах строкой, например "200000000000".`);
  const d = parseAmount(v);
  if (!d) return bad('Укажите сумму больше нуля, не более двух знаков после запятой и не больше разумного предела.');
  return d;
}
function days(o: Obj, k: string, max = 3650): number {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > max) return bad(`Поле «${k}» — целое число дней от 1 до ${max}.`);
  return v;
}
function fraction(o: Obj, k: string): Decimal {
  const v = o[k];
  if (typeof v !== 'string' || !/^0(\.\d{1,8})?$/.test(v)) return bad(`Поле «${k}» — ставка долей единицы строкой, например "0.22".`);
  const d = D(v);
  if (d.lte(0) || d.gte(1)) return bad('Ставка должна быть больше 0% и меньше 100% годовых.');
  return d;
}
const key = (o: Obj, k = 'idempotencyKey'): string => {
  const v = o[k];
  if (typeof v !== 'string' || !KEY.test(v)) return bad(`Поле «${k}» — уникальный ключ операции из 8–100 букв, цифр, «-» и «_».`);
  return v;
};

export function guard<T>(f: () => T): Parsed<T> {
  try {
    return good(f());
  } catch (e) {
    if (e instanceof Bad) return fail(e.message);
    return fail('Не удалось разобрать данные запроса.');
  }
}

const INSTRUMENTS = ['deposit_retail', 'deposit_corp', 'current_account', 'bond_issue'] as const;

export function parseOperationInput(json: unknown): Parsed<OperationInput> {
  return guard<OperationInput>(() => {
    if (!isObj(json)) return bad('Данные операции должны быть объектом.');
    const type = json.type;
    switch (type) {
      case 'raise': {
        only(json, ['type', 'instrument', 'amount', 'termDays', 'fx']);
        const instrument = oneOf(json, 'instrument', INSTRUMENTS);
        const fx = json.fx === undefined ? undefined : typeof json.fx === 'boolean' ? json.fx : bad('Поле «fx» — true или false.');
        const out: OperationInput = { type: 'raise', instrument, amount: money(json, 'amount') };
        if (instrument !== 'current_account') out.termDays = days(json, 'termDays');
        else if (json.termDays !== undefined) bad('У текущих счетов срока нет.');
        if (fx !== undefined) out.fx = fx;
        return out;
      }
      case 'repo':
        only(json, ['type', 'amount', 'termDays']);
        return { type: 'repo', amount: money(json, 'amount'), termDays: days(json, 'termDays') };
      case 'capital':
        only(json, ['type', 'amount']);
        return { type: 'capital', amount: money(json, 'amount') };
      case 'loan':
        only(json, ['type', 'loanType', 'borrowerId', 'amount', 'rate', 'termDays', 'collateral', 'paymentMode']);
        return {
          type: 'loan', loanType: id(json, 'loanType'), borrowerId: id(json, 'borrowerId'), amount: money(json, 'amount'),
          rate: fraction(json, 'rate'), termDays: days(json, 'termDays'), collateral: id(json, 'collateral'),
          paymentMode: oneOf(json, 'paymentMode', ['interest_day', 'at_maturity'] as const),
        };
      case 'bond_buy':
        only(json, ['type', 'termDays', 'face']);
        return { type: 'bond_buy', termDays: days(json, 'termDays'), face: money(json, 'face') };
      case 'bond_sell':
        only(json, ['type', 'lotId', 'face']);
        return { type: 'bond_sell', lotId: id(json, 'lotId'), face: money(json, 'face') };
      case 'extend_deposit':
        only(json, ['type', 'dealId', 'extraDays', 'amount']);
        return { type: 'extend_deposit', dealId: id(json, 'dealId'), extraDays: days(json, 'extraDays', 365), amount: money(json, 'amount') };
      case 'accept_offer':
        only(json, ['type', 'offerId']);
        return { type: 'accept_offer', offerId: id(json, 'offerId') };
      default:
        return bad('Неизвестный вид операции.');
    }
  });
}

export function parsePreviewInput(json: unknown): Parsed<{ input: OperationInput }> {
  if (!isObj(json)) return fail('Тело запроса должно быть объектом.');
  const extra = Object.keys(json).find((k) => k !== 'input');
  if (extra) return fail(`Лишнее или неизвестное поле «${extra}».`);
  const input = parseOperationInput(json.input);
  return input.ok ? good({ input: input.value }) : input;
}

export function parseCommitInput(json: unknown): Parsed<{ input: OperationInput; idempotencyKey: string; expectedHash?: string }> {
  return guard(() => {
    if (!isObj(json)) return bad('Тело запроса должно быть объектом.');
    only(json, ['input', 'idempotencyKey', 'expectedHash']);
    const input = parseOperationInput(json.input);
    if (!input.ok) return bad(input.message);
    const out: { input: OperationInput; idempotencyKey: string; expectedHash?: string } = { input: input.value, idempotencyKey: key(json) };
    if (json.expectedHash !== undefined) {
      if (typeof json.expectedHash !== 'string' || !HASH.test(json.expectedHash)) return bad('Поле «expectedHash» — хэш условий из предпросмотра.');
      out.expectedHash = json.expectedHash;
    }
    return out;
  });
}

export function parseOrderInput(json: unknown): Parsed<{ side: 'offer' | 'request'; amount: Decimal; rate: Decimal; termDays: number; idempotencyKey: string }> {
  return guard(() => {
    if (!isObj(json)) return bad('Тело запроса должно быть объектом.');
    only(json, ['side', 'amount', 'rate', 'termDays', 'idempotencyKey']);
    return {
      side: oneOf(json, 'side', ['offer', 'request'] as const), amount: money(json, 'amount'), rate: fraction(json, 'rate'),
      termDays: days(json, 'termDays', 365), idempotencyKey: key(json),
    };
  });
}

export function parseTakeInput(json: unknown): Parsed<{ orderId: string; amount: Decimal; idempotencyKey: string }> {
  return guard(() => {
    if (!isObj(json)) return bad('Тело запроса должно быть объектом.');
    only(json, ['orderId', 'amount', 'idempotencyKey']);
    return { orderId: id(json, 'orderId'), amount: money(json, 'amount'), idempotencyKey: key(json) };
  });
}

export function parseCancelInput(json: unknown): Parsed<{ orderId: string }> {
  return guard(() => {
    if (!isObj(json)) return bad('Тело запроса должно быть объектом.');
    only(json, ['orderId']);
    return { orderId: id(json, 'orderId') };
  });
}

export function parseDeclineInput(json: unknown): Parsed<{ offerId: string }> {
  return guard(() => {
    if (!isObj(json)) return bad('Тело запроса должно быть объектом.');
    only(json, ['offerId']);
    return { offerId: id(json, 'offerId') };
  });
}

const frac = (d: Decimal): string => d.toFixed(8).replace(/0+$/, '').replace(/\.$/, '') || '0';

/** Обратное преобразование: операция движка → JSON в формате входа API (чтобы экран мог отправить готовый вариант решения как есть). */
export function serializeOperationInput(i: OperationInput): Record<string, unknown> {
  switch (i.type) {
    case 'raise':
      return { type: 'raise', instrument: i.instrument, amount: i.amount.toFixed(2), ...(i.termDays !== undefined ? { termDays: i.termDays } : {}), ...(i.fx ? { fx: true } : {}) };
    case 'repo': return { type: 'repo', amount: i.amount.toFixed(2), termDays: i.termDays };
    case 'capital': return { type: 'capital', amount: i.amount.toFixed(2) };
    case 'loan':
      return { type: 'loan', loanType: i.loanType, borrowerId: i.borrowerId, amount: i.amount.toFixed(2), rate: frac(i.rate), termDays: i.termDays, collateral: i.collateral, paymentMode: i.paymentMode };
    case 'bond_buy': return { type: 'bond_buy', termDays: i.termDays, face: i.face.toFixed(2) };
    case 'bond_sell': return { type: 'bond_sell', lotId: i.lotId, face: i.face.toFixed(2) };
    case 'extend_deposit': return { type: 'extend_deposit', dealId: i.dealId, extraDays: i.extraDays, amount: i.amount.toFixed(2) };
    case 'accept_offer': return { type: 'accept_offer', offerId: i.offerId };
  }
}
