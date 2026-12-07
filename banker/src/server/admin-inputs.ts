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
