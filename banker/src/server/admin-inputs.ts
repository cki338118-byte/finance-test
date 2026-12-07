import { defaultOptions, type GameOptions } from '../engine/gameOptions';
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
