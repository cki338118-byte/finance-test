import type Decimal from 'decimal.js';
import type { GameEvent } from '../engine/events';
import { defaultOptions, type GameOptions } from '../engine/gameOptions';
import { D } from '../engine/money';
import type { JournalFilter, JournalGroup } from '../lib/admin-types';
import { parseSettingValue, type SettingDef } from '../engine/settings';
import type { Rating } from '../engine/types';
import { isBotStyle, type BotStyle } from './bot';
import { bad, guard, isObj, only, type Parsed } from './inputs';

/** Строгий разбор ввода администратора: лишние поля, не те типы и мусор — понятный русский отказ. */

const NAME_RE = /[\u0000-\u001f\u007f]/;

/** Название команды: 1–40 знаков после обрезки пробелов, без управляющих символов. */
function teamName(v: unknown): string {
  if (typeof v !== 'string') return bad('Название команды должно быть текстом.');
  const t = v.trim();
  if (!t) return bad('Название команды не может быть пустым.');
  if (t.length > 40) return bad('Название команды не длиннее 40 знаков.');
  if (NAME_RE.test(t)) return bad('В названии команды есть недопустимые символы.');
  return t;
}

const lower = (s: string) => s.toLocaleLowerCase('ru');

export interface NewGameInput { name: string; totalDays: number; teams: string[] }

export function parseNewGame(json: unknown): Parsed<NewGameInput> {
  return guard(() => {
    if (!isObj(json)) return bad('Тело запроса должно быть объектом.');
    only(json, ['name', 'totalDays', 'teams']);
    if (typeof json.name !== 'string' || !json.name.trim() || json.name.trim().length > 80 || NAME_RE.test(json.name)) return bad('Название игры — от 1 до 80 знаков.');
    if (typeof json.totalDays !== 'number' || !Number.isInteger(json.totalDays) || json.totalDays < 5 || json.totalDays > 120) return bad('Число дней игры — целое число от 5 до 120.');
    if (!Array.isArray(json.teams) || json.teams.length < 1 || json.teams.length > 40) return bad('Укажите от 1 до 40 команд.');
    const teams = json.teams.map(teamName);
    const seen = new Set<string>();
    for (const t of teams) {
      if (seen.has(lower(t))) return bad(`Название команды «${t}» повторяется: названия должны отличаться (регистр не важен).`);
      seen.add(lower(t));
    }
    return { name: json.name.trim(), totalDays: json.totalDays, teams };
  });
}

export function parseTeamInput(json: unknown): Parsed<{ name: string }> {
  return guard(() => {
    if (!isObj(json)) return bad('Тело запроса должно быть объектом.');
    only(json, ['name']);
    return { name: teamName(json.name) };
  });
}

/** Добавить бота: стиль из списка (осторожный, взвешенный, смелый). */
export function parseBotInput(json: unknown): Parsed<{ style: BotStyle }> {
  return guard(() => {
    if (!isObj(json)) return bad('Тело запроса должно быть объектом {"style": "careful" | "balanced" | "bold"}.');
    only(json, ['style']);
    if (!isBotStyle(json.style)) return bad('Выберите стиль бота: «Осторожный», «Взвешенный» или «Смелый».');
    return { style: json.style };
  });
}

const wholeDay = (v: unknown, what: string): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 1000) return bad(`${what} — целое число дней от 1 до 1000.`);
  return v;
};

export function parseCloseDay(json: unknown): Parsed<{ expectedDay: number }> {
  return guard(() => {
    if (!isObj(json)) return bad('Тело запроса должно быть объектом.');
    only(json, ['expectedDay']);
    return { expectedDay: wholeDay(json.expectedDay, 'День, который закрывается') };
  });
}

export function parseAdvance(json: unknown): Parsed<{ targetDay: number }> {
  return guard(() => {
    if (!isObj(json)) return bad('Тело запроса должно быть объектом.');
    only(json, ['targetDay']);
    return { targetDay: wholeDay(json.targetDay, 'День, к которому нужно перейти') };
  });
}

export function parseLessonTimer(json: unknown): Parsed<{ minutes: number | null }> {
  return guard(() => {
    if (!isObj(json)) return bad('Тело запроса должно быть объектом.');
    only(json, ['minutes']);
    const m = json.minutes;
    if (m === null) return { minutes: null };
    if (typeof m !== 'number' || !Number.isInteger(m) || m < 1 || m > 240) return bad('Время до конца занятия — целое число минут от 1 до 240 (или null, чтобы убрать таймер).');
    return { minutes: m };
  });
}

/** Изменения параметров игры: только булевы значения известных ключей, хотя бы один. */
export function parseOptionsPatch(json: unknown): Parsed<Partial<GameOptions>> {
  return guard(() => {
    if (!isObj(json)) return bad('Тело запроса должно быть объектом.');
    const known = Object.keys(defaultOptions());
    only(json, known);
    if (!Object.keys(json).length) return bad('Укажите хотя бы один параметр игры.');
    for (const k of Object.keys(json)) if (typeof json[k] !== 'boolean') return bad(`Параметр «${k}» принимает только значения «включено» и «выключено».`);
    return json as Partial<GameOptions>;
  });
}

/** Пакет изменений настроек: `{ changes: { путь: "значение" } }`, от 1 до 120 пар, значения — короткие строки. */
export function parseSettingsChanges(json: unknown): Parsed<{ changes: Record<string, string> }> {
  return guard(() => {
    if (!isObj(json)) return bad('Тело запроса должно быть объектом.');
    only(json, ['changes']);
    const c = json.changes;
    if (!isObj(c)) return bad('Поле «changes» — объект «параметр: значение».');
    const keys = Object.keys(c);
    if (keys.length < 1 || keys.length > 120) return bad('Укажите от 1 до 120 изменений.');
    const out: Record<string, string> = Object.create(null);
    for (const k of keys) {
      const v = c[k];
      if (k.length > 100) return bad('Слишком длинное имя параметра.');
      if (typeof v !== 'string') return bad(`Значение параметра «${k}» должно быть строкой, например "16,5".`);
      if (v.length > 40) return bad(`Значение параметра «${k}» слишком длинное.`);
      out[k] = v;
    }
    return { changes: { ...out } };
  });
}

export interface BorrowerPatch { rating?: Rating; demandLimit?: Decimal; maxRateBase?: Decimal }

const DEMAND_DEF: SettingDef = { path: 'borrower.demandLimit', label: 'Спрос заёмщика', section: '', help: '', unit: 'billions', min: 0, max: 10000 };
const MAX_RATE_DEF: SettingDef = { path: 'borrower.maxRate', label: 'Максимальная ставка заёмщика', section: '', help: '', unit: 'percent', min: 1, max: 99 };

/** Профиль заёмщика: рейтинг A–D, спрос 0–10 000 млрд, максимальная ставка 1–99 % (значения — строки в экранных единицах). */
export function parseBorrowerPatch(json: unknown): Parsed<BorrowerPatch> {
  return guard(() => {
    if (!isObj(json)) return bad('Тело запроса должно быть объектом.');
    only(json, ['rating', 'demandLimitBn', 'maxRatePercent']);
    if (!Object.keys(json).length) return bad('Укажите, что изменить: рейтинг, спрос или максимальную ставку.');
    const out: BorrowerPatch = {};
    if (json.rating !== undefined) {
      if (typeof json.rating !== 'string' || !['A', 'B', 'C', 'D'].includes(json.rating)) return bad('Рейтинг — одна из букв A, B, C, D.');
      out.rating = json.rating as Rating;
    }
    if (json.demandLimitBn !== undefined) {
      if (typeof json.demandLimitBn !== 'string') return bad('Спрос заёмщика — строка в млрд сумов, например "50".');
      const r = parseSettingValue(DEMAND_DEF, json.demandLimitBn);
      if (!r.ok) return bad(`Спрос заёмщика: ${r.message}`);
      out.demandLimit = r.raw as Decimal;
    }
    if (json.maxRatePercent !== undefined) {
      if (typeof json.maxRatePercent !== 'string') return bad('Максимальная ставка — строка в процентах, например "25".');
      const r = parseSettingValue(MAX_RATE_DEF, json.maxRatePercent);
      if (!r.ok) return bad(`Максимальная ставка: ${r.message}`);
      out.maxRateBase = r.raw as Decimal;
    }
    return out;
  });
}

// ---------------------------------------------------------------- события администратора

/** Что известно об игре: какие банки и заёмщики в ней есть и какой сейчас день (для проверки сроков предложения). */
export interface EventKnown { bankIds: Set<string>; borrowerIds: Set<string>; day: number }

const fmtBound = (n: number) => String(n).replace('.', ',');

/** Число в экранных единицах — строкой («2,5», «-1,5»): границы включительно, не больше `decimals` знаков после запятой. */
function eventNumber(v: unknown, what: string, o: { min: number; max: number; decimals: number }): Decimal {
  if (typeof v !== 'string') return bad(`${what} — число цифрами, переданное строкой, например "2,5".`);
  const norm = v.trim().replace(',', '.');
  if (!/^-?\d{1,9}(\.\d+)?$/.test(norm)) return bad(`${what}: введите число цифрами, например 2,5.`);
  if ((norm.split('.')[1] ?? '').length > o.decimals) return bad(`${what}: после запятой можно не больше ${o.decimals} знаков.`);
  const d = D(norm);
  if (d.lt(o.min) || d.gt(o.max)) return bad(`${what}: допустимо от ${fmtBound(o.min)} до ${fmtBound(o.max)}.`);
  return d;
}

function eventInt(v: unknown, what: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) return bad(`${what} — целое число от ${min} до ${max}.`);
  return v;
}

function eventBank(v: unknown, known: EventKnown): string {
  if (typeof v !== 'string' || !known.bankIds.has(v)) return bad('Выбранный банк не найден в этой игре.');
  return v;
}

function eventBanks(v: unknown, known: EventKnown): string[] {
  if (!Array.isArray(v)) return bad('Список банков — массив идентификаторов.');
  if (v.length < 1) return bad('Выберите хотя бы один банк.');
  if (v.length > 100) return bad('Слишком много банков в списке.');
  const seen = new Set<string>();
  for (const id of v) {
    const bank = eventBank(id, known);
    if (seen.has(bank)) return bad('Один и тот же банк указан дважды.');
    seen.add(bank);
  }
  return v as string[];
}

function eventBorrower(v: unknown, known: EventKnown): string {
  if (typeof v !== 'string' || !known.borrowerIds.has(v)) return bad('Заёмщик не найден в этой игре.');
  return v;
}

/**
 * Событие администратора из запроса `{ type, ...параметры }` (проценты, млрд и дни — в экранных единицах) в событие движка.
 * Лишние поля, чужие банки и заёмщики, числа вне границ — понятный русский отказ; ничего не применяется.
 */
export function parseEventInput(json: unknown, known: EventKnown): Parsed<GameEvent> {
  return guard(() => {
    if (!isObj(json)) return bad('Тело запроса должно быть объектом.');
    if (typeof json.type !== 'string') return bad('Укажите вид события в поле «type».');
    switch (json.type) {
      case 'mass_withdrawal':
        only(json, ['type', 'share', 'bankIds']);
        return { type: 'mass_withdrawal', share: eventNumber(json.share, 'Доля вкладов, %', { min: 1, max: 100, decimals: 2 }).div(100), bankIds: eventBanks(json.bankIds, known) };
      case 'borrower_default':
        only(json, ['type', 'borrowerId']);
        return { type: 'borrower_default', borrowerId: eventBorrower(json.borrowerId, known) };
      case 'crisis': {
        only(json, ['type', 'severity']);
        const severity = eventInt(json.severity, 'Сила кризиса', 1, 3);
        return { type: 'crisis', severity: severity as 1 | 2 | 3 };
      }
      case 'rate_hike': {
        only(json, ['type', 'deltaPercent']);
        const delta = eventNumber(json.deltaPercent, 'Изменение ставок, п.п.', { min: -10, max: 10, decimals: 2 });
        if (delta.isZero()) return bad('Изменение ставок не может быть нулевым.');
        return { type: 'rate_hike', deltaRate: delta.div(100) };
      }
      case 'fx_change':
        only(json, ['type', 'newRate']);
        return { type: 'fx_change', newRate: eventNumber(json.newRate, 'Новый курс доллара, сумов', { min: 1000, max: 1_000_000, decimals: 2 }) };
      case 'big_depositor':
        only(json, ['type', 'bankId', 'amountBn', 'termDays', 'ratePercent', 'expiresDay']);
        return {
          type: 'big_depositor', bankId: eventBank(json.bankId, known),
          amount: eventNumber(json.amountBn, 'Сумма вклада, млрд сумов', { min: 0.001, max: 10_000, decimals: 3 }).times(1e9),
          termDays: eventInt(json.termDays, 'Срок вклада, дней', 7, 60),
          rate: eventNumber(json.ratePercent, 'Ставка вклада, % годовых', { min: 0.01, max: 99, decimals: 2 }).div(100),
          expiresDay: eventInt(json.expiresDay, 'День, до которого действует предложение', known.day, known.day + 365),
        };
      case 'early_repayment': {
        only(json, ['type', 'borrowerId', 'bankIds']);
        const borrowerId = eventBorrower(json.borrowerId, known);
        return json.bankIds === undefined ? { type: 'early_repayment', borrowerId } : { type: 'early_repayment', borrowerId, bankIds: eventBanks(json.bankIds, known) };
      }
      case 'inspection':
        only(json, ['type', 'bankIds']);
        return { type: 'inspection', bankIds: eventBanks(json.bankIds, known) };
      default:
        return bad('Неизвестный вид события.');
    }
  });
}

// ---------------------------------------------------------------- журнал операций

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JOURNAL_PARAMS = ['bankId', 'group', 'fromDay', 'toDay', 'text', 'before', 'limit'];
const GROUPS: JournalGroup[] = ['all', 'player', 'payments', 'fines', 'system'];

/** Параметры адреса журнала → фильтр. Неизвестные и повторяющиеся параметры, мусор вместо чисел — понятный отказ. */
export function parseJournalQuery(q: URLSearchParams): Parsed<JournalFilter> {
  return guard(() => {
    for (const key of new Set(q.keys())) {
      if (!JOURNAL_PARAMS.includes(key)) return bad(`Неизвестный параметр «${key}».`);
      if (q.getAll(key).length > 1) return bad(`Параметр «${key}» указан несколько раз.`);
    }
    const out: JournalFilter = {};
    const num = (key: string, what: string, min: number, max: number): number | undefined => {
      const raw = q.get(key);
      if (raw === null) return undefined;
      if (!/^\d{1,9}$/.test(raw) || Number(raw) < min || Number(raw) > max) return bad(`${what} — целое число от ${min} до ${max}.`);
      return Number(raw);
    };
    const bankId = q.get('bankId');
    if (bankId !== null) {
      if (!UUID_RE.test(bankId)) return bad('Банк указан неверно: выберите банк из списка.');
      out.bankId = bankId;
    }
    const group = q.get('group');
    if (group !== null) {
      if (!GROUPS.includes(group as JournalGroup)) return bad('Группа записей — одна из: все, операции игроков, платежи, штрафы, служебные.');
      out.group = group as JournalGroup;
    }
    out.fromDay = num('fromDay', 'День «с»', 1, 9999);
    out.toDay = num('toDay', 'День «по»', 1, 9999);
    if (out.fromDay !== undefined && out.toDay !== undefined && out.fromDay > out.toDay) return bad('День «с» не может быть позже дня «по».');
    const text = q.get('text');
    if (text !== null) {
      if (text.length > 60) return bad('Поиск — не больше 60 знаков.');
      if (NAME_RE.test(text)) return bad('В поиске есть недопустимые символы.');
      if (text.trim()) out.text = text.trim();
    }
    out.before = num('before', 'Курсор «before»', 1, 999_999_999);
    out.limit = num('limit', 'Число записей на странице', 1, 200);
    for (const k of Object.keys(out) as (keyof JournalFilter)[]) if (out[k] === undefined) delete out[k];
    return out;
  });
}

// ---------------------------------------------------------------- демо-игра

/** Тело запроса «Создать демо-игру» — пустой объект: никаких параметров демо не принимает. */
export function parseDemoInput(json: unknown): Parsed<Record<string, never>> {
  return guard(() => {
    if (!isObj(json)) return bad('Тело запроса должно быть пустым объектом {}.');
    only(json, []);
    return {};
  });
}

/** Удаление игры: преподаватель вводит название игры ещё раз — защита от случайного нажатия. */
export function parseDeleteGame(json: unknown): Parsed<{ confirmName: string }> {
  return guard(() => {
    if (!isObj(json)) return bad('Тело запроса должно быть объектом {"confirmName": "название игры"}.');
    only(json, ['confirmName']);
    const v = json.confirmName;
    if (typeof v !== 'string' || !v.trim()) return bad('Введите название игры, чтобы подтвердить удаление.');
    return { confirmName: v.trim() };
  });
}
