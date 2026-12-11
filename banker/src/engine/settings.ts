import Decimal from 'decimal.js';
import { configToJson, defaultConfig } from './config';
import { D } from './money';
import type { GameConfig } from './types';

/**
 * Каталог настроек, которые преподаватель может менять в ходе игры: проверка значений, применение пакетом
 * («всё или ничего») и различие с настройками по умолчанию для хранения в `games.config`.
 * Значения передаются строками в привычных единицах: проценты («16,5»), млрд сумов («2,5»), дни, целые, режим.
 */

export type SettingUnit = 'percent' | 'billions' | 'days' | 'count' | 'mode';

export interface SettingDef {
  path: string; label: string; section: string; help: string; unit: SettingUnit;
  /** Границы в тех же единицах, что и значение (для режима не используются). */
  min?: number; max?: number;
}
export interface SettingView extends SettingDef { value: string; defaultValue: string; changed: boolean }
export interface AppliedChange { path: string; label: string; from: string; to: string }
export interface SettingError { path: string; message: string }

const BILLION = D(1e9);
const MAX_DECIMALS: Record<'percent' | 'billions', number> = { percent: 4, billions: 3 };
const UNIT_WORD: Record<SettingUnit, string> = { percent: ' %', billions: ' млрд сумов', days: ' дней', count: '', mode: '' };

// ---------------------------------------------------------------- каталог

const defs: SettingDef[] = [];
const add = (section: string, unit: SettingUnit, path: string, label: string, help: string, min?: number, max?: number) =>
  defs.push({ path, label, section, help, unit, min, max });

const pct = (section: string, path: string, label: string, help: string, min = 0, max = 99) => add(section, 'percent', path, label, help, min, max);

const S_RATES = 'Ставки';
pct(S_RATES, 'rates.currentAccount', 'Текущие счета: ставка', 'Сколько банк платит клиентам за деньги на текущих счетах (в год).');
pct(S_RATES, 'rates.depositRetail.0.rate', 'Депозиты населения до 30 дней: ставка', 'Базовая ставка по коротким депозитам населения (в год).');
pct(S_RATES, 'rates.depositRetail.1.rate', 'Депозиты населения дольше 30 дней: ставка', 'Базовая ставка по длинным депозитам населения (в год).');
pct(S_RATES, 'rates.depositCorp.0.rate', 'Депозиты предприятий до 30 дней: ставка', 'Базовая ставка по коротким депозитам предприятий (в год).');
pct(S_RATES, 'rates.depositCorp.1.rate', 'Депозиты предприятий дольше 30 дней: ставка', 'Базовая ставка по длинным депозитам предприятий (в год).');
pct(S_RATES, 'rates.fxDeposit', 'Валютные депозиты: ставка', 'Ставка по депозитам в долларах (в год).');
pct(S_RATES, 'rates.bondIssue', 'Облигации банка: ставка', 'Ставка, под которую банк выпускает собственные облигации (в год).');
pct(S_RATES, 'rates.interbankRef', 'Межбанк: опорная ставка', 'Ориентир ставки межбанковских кредитов, когда живых заявок нет (в год).');
pct(S_RATES, 'rates.interbankSpread', 'Межбанк: надбавка к опорной ставке', 'Добавляется к опорной ставке, когда считается стоимость межбанковского кредита.');
pct(S_RATES, 'rates.repo', 'РЕПО: ставка', 'Ставка по сделкам РЕПО под залог облигаций (в год).');
pct(S_RATES, 'rates.repoHaircut', 'РЕПО: дисконт к залогу', 'Какую долю стоимости облигаций банк не может получить деньгами при РЕПО.', 0, 90);
pct(S_RATES, 'rates.govBase', 'Госбумаги: базовая доходность', 'Доходность государственных облигаций с самым коротким сроком (в год).');
pct(S_RATES, 'rates.govSlope', 'Госбумаги: надбавка за длинный срок', 'Насколько доходность выше у облигаций со сроком 60 дней и больше.', 0, 50);
pct(S_RATES, 'rates.bondSellSpread', 'Облигации: потеря при продаже', 'Доля стоимости, которую банк теряет, продавая облигации до срока.', 0, 50);
pct(S_RATES, 'rates.emergencyRate', 'Аварийный кредит: ставка', 'Ставка кредита регулятора, когда банку не хватило денег на платёж (в год).');
pct(S_RATES, 'rates.emergencyFine', 'Аварийный кредит: штраф', 'Штраф за новый аварийный долг — доля от суммы долга.', 0, 100);
pct(S_RATES, 'rates.extensionPremium', 'Продление депозита: надбавка', 'Насколько выше ставка по продлённой части депозита.');
pct(S_RATES, 'rates.violationPremium', 'Надбавка к ставкам за каждое нарушение', 'Вкладчики требуют больше, если банк нарушает нормативы: надбавка за каждое нарушение.', 0, 20);

const S_LIMITS = 'Лимиты привлечения';
const RAISE: [string, string][] = [['deposit_retail', 'депозиты населения'], ['deposit_corp', 'депозиты предприятий'], ['current_account', 'текущие счета'], ['bond_issue', 'облигации банка']];
for (const [key, name] of RAISE) add(S_LIMITS, 'billions', `limits.dailyRaise.${key}`, `Дневной лимит: ${name}`, 'Сколько можно привлечь одному банку за игровой день.', 0, 100000);
pct(S_LIMITS, 'limits.capitalInjectionShare', 'Взносы акционеров: лимит', 'Какую долю стартового капитала акционеры могут внести за игру.', 0, 100);
add(S_LIMITS, 'billions', 'limits.minLot', 'Минимальная сумма сделки', 'Меньше этой суммы межбанковскую заявку принять нельзя (кроме последнего остатка).', 0.001, 1000);
const TERMS: [string, string][] = [['deposit_retail', 'депозитов населения'], ['deposit_corp', 'депозитов предприятий'], ['bond_issue', 'облигаций банка'], ['repo', 'РЕПО'], ['interbank', 'межбанковского кредита'], ['bond_buy', 'покупки облигаций']];
for (const [key, name] of TERMS) {
  add(S_LIMITS, 'days', `limits.terms.${key}.min`, `Срок ${name}: от`, 'Самый короткий срок в днях.', 1, 365);
  add(S_LIMITS, 'days', `limits.terms.${key}.max`, `Срок ${name}: до`, 'Самый длинный срок в днях.', 1, 365);
}

const S_NORMS = 'Нормативы и штрафы';
const NORMS: [string, string, number][] = [
  ['reserve', 'Обязательные резервы', 1000], ['car', 'Достаточность капитала', 100], ['lcr', 'Деньги для выплат на 30 дней', 1000],
  ['nsfr', 'Устойчивое фондирование', 1000], ['hqla', 'Доля быстро продаваемых активов', 100], ['largeExposure', 'Крупные кредиты одному заёмщику', 100],
];
for (const [key, name, max] of NORMS) {
  pct(S_NORMS, `norms.${key}.limit`, `${name}: граница`, 'Значение, которое норматив должен выполнять (минимум или максимум — зависит от норматива).', 0, max);
  add(S_NORMS, 'mode', `norms.${key}.mode`, `${name}: режим`, 'allow — нарушать можно и платить штраф; forbid — операции, нарушающие норматив, запрещены.');
  add(S_NORMS, 'billions', `norms.${key}.fine.fixed`, `${name}: штраф за день, фиксированная часть`, 'Штраф за каждый день нарушения, независимо от размера нарушения.', 0, 1000);
  pct(S_NORMS, `norms.${key}.fine.pct`, `${name}: штраф за день, доля нарушения`, 'Какую долю размера нарушения добавляет штраф за каждый день.', 0, 100);
}
pct(S_NORMS, 'reserveRates.uzs', 'Резерв по сумовым депозитам', 'Какую долю сумовых депозитов и счетов банк держит в резерве.', 0, 100);
pct(S_NORMS, 'reserveRates.fx', 'Резерв по валютным депозитам', 'Какую долю валютных депозитов банк держит в резерве.', 0, 100);

const S_CREDIT = 'Кредиты и заёмщики';
const LOANS: [string, string][] = [['corporate', 'кредит предприятию'], ['investment', 'инвестиционный кредит'], ['small_business', 'кредит малому бизнесу'], ['consumer', 'потребительский кредит'], ['mortgage', 'ипотека']];
for (const [key, name] of LOANS) {
  add(S_CREDIT, 'days', `loanTypes.${key}.maxDays`, `Срок: ${name}, не больше`, 'Самый длинный срок кредита в днях.', 1, 365);
  pct(S_CREDIT, `loanTypes.${key}.fee`, `Комиссия: ${name}`, 'Комиссия за выдачу — доля суммы кредита; банк получает её сразу.', 0, 20);
}
for (const r of ['A', 'B', 'C', 'D']) {
  pct(S_CREDIT, `pdPerMonth.${r}`, `Вероятность невозврата за месяц: рейтинг ${r}`, 'Какая доля кредитов такого заёмщика в среднем не возвращается за 30 дней.', 0, 100);
  pct(S_CREDIT, `maxRateByRating.${r}`, `Максимальная ставка заёмщика: рейтинг ${r}`, 'Выше этой ставки заёмщик с таким рейтингом кредит не берёт (в год).', 0.1, 99);
}
const COLL: [string, string][] = [['none', 'без залога'], ['equipment', 'оборудование'], ['real_estate', 'недвижимость'], ['guarantee', 'гарантия'], ['cash', 'деньги на депозите']];
for (const [key, name] of COLL) pct(S_CREDIT, `lgd.${key}`, `Потери при невозврате: ${name}`, 'Какую долю кредита банк теряет, если заёмщик не вернул деньги.', 0, 100);
pct(S_CREDIT, 'opexAnnualRate', 'Расходы на содержание банка', 'Какая доля активов тратится на содержание банка за год.', 0, 50);
pct(S_CREDIT, 'recoveryRate', 'Возмещение кредиторам при отзыве лицензии', 'Какую долю долга получают кредиторы банка, у которого отозвали лицензию.', 0, 100);

const S_REG = 'Регулятор';
pct(S_REG, 'license.carMin', 'Лицензия: минимальная достаточность капитала', 'Если капитал ниже этой доли несколько дней подряд, лицензию отзывают.', 0, 100);
add(S_REG, 'days', 'license.carDays', 'Лицензия: дней подряд с низким капиталом', 'Сколько дней подряд капитал может быть ниже минимума.', 1, 30);
add(S_REG, 'billions', 'license.minCapital', 'Лицензия: минимальный капитал банка', 'Если собственный капитал банка ниже этой суммы несколько дней подряд, лицензию отзывают (в реальности минимальный уставный капитал банка в Узбекистане — 500 млрд сумов).', 0, 100000);
add(S_REG, 'days', 'license.minCapitalDays', 'Лицензия: дней подряд с капиталом ниже минимума', 'Сколько дней подряд капитал может быть ниже минимума, прежде чем отзовут лицензию.', 1, 30);
add(S_REG, 'days', 'license.emergencyDays', 'Лицензия: дней с аварийным кредитом', 'Сколько дней подряд банк может не возвращать аварийный кредит.', 1, 30);
pct(S_REG, 'inspection.autoProbability', 'Автопроверка: вероятность в день', 'Шанс, что регулятор сам проведёт внеплановую проверку банка с нарушениями.', 0, 100);
add(S_REG, 'count', 'inspection.fineMultiplier', 'Внеплановая проверка: во сколько раз больше штраф', 'Штраф за нарушения при проверке — обычный штраф, умноженный на это число.', 1, 10);
add(S_REG, 'count', 'inspection.minViolations', 'Автопроверка: сколько нарушений нужно', 'Сколько нарушений должно быть у банка, чтобы возможна была автопроверка.', 1, 6);

const S_RISK = 'Пороги рисков';
pct(S_RISK, 'riskThresholds.concentrationHigh', 'Концентрация: высокий риск от', 'Доля трёх крупнейших заёмщиков, с которой риск считается высоким.', 0, 100);
pct(S_RISK, 'riskThresholds.concentrationMedium', 'Концентрация: средний риск от', 'Доля трёх крупнейших заёмщиков, с которой риск считается средним.', 0, 100);
pct(S_RISK, 'riskThresholds.lossHigh', 'Возможный ущерб: высокий риск от', 'Какая доля капитала под угрозой, чтобы риск считался высоким.', 0, 100);
pct(S_RISK, 'riskThresholds.lossMedium', 'Возможный ущерб: средний риск от', 'Какая доля капитала под угрозой, чтобы риск считался средним.', 0, 100);
pct(S_RISK, 'riskThresholds.interestShock', 'Рост ставок для проверки риска', 'На сколько процентных пунктов растут ставки в проверке процентного риска.', 0, 50);
pct(S_RISK, 'riskThresholds.fxShock', 'Изменение курса для проверки риска', 'На сколько процентов меняется курс доллара в проверке валютного риска.', 0, 100);

export const SETTINGS: SettingDef[] = defs;
const BY_PATH = new Map(defs.map((d) => [d.path, d]));

// ---------------------------------------------------------------- чтение и запись по пути

type Raw = Decimal | number | string;

function getRaw(cfg: GameConfig, path: string): Raw {
  let cur: unknown = cfg;
  for (const part of path.split('.')) cur = (cur as Record<string, unknown>)[part];
  return cur as Raw;
}

/** Копия настроек с одним изменённым листом (остальное разделяется, Decimal неизменяемы). */
function setRaw(cfg: GameConfig, path: string, value: Raw): GameConfig {
  const parts = path.split('.');
  const rec = (node: unknown, i: number): unknown => {
    const key = parts[i];
    const copy: unknown = Array.isArray(node) ? [...node] : { ...(node as object) };
    (copy as Record<string, unknown>)[key] = i === parts.length - 1 ? value : rec((node as Record<string, unknown>)[key], i + 1);
    return copy;
  };
  return rec(cfg, 0) as GameConfig;
}

const trim = (s: string) => s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
const comma = (s: string) => s.replace('.', ',');

/** Значение в экранных единицах: «16,5», «2,5», «30», «allow». */
function show(def: SettingDef, raw: Raw): string {
  switch (def.unit) {
    case 'percent': return comma(trim((raw as Decimal).times(100).toFixed()));
    case 'billions': return comma(trim((raw as Decimal).div(BILLION).toFixed()));
    case 'days': case 'count': return String(raw);
    case 'mode': return String(raw);
  }
}

const fmtBound = (n: number) => comma(String(n));

/** Разбирает введённое значение: Decimal/число/режим либо текст ошибки. Используется и для профилей заёмщиков. */
export function parseSettingValue(def: SettingDef, input: string): { ok: true; raw: Raw; shown: Decimal | string } | { ok: false; message: string } {
  const text = typeof input === 'string' ? input.trim() : '';
  if (def.unit === 'mode') {
    return text === 'allow' || text === 'forbid'
      ? { ok: true, raw: text, shown: text }
      : { ok: false, message: 'Выберите режим: allow (разрешено платить штраф) или forbid (запрещено — такие операции блокируются).' };
  }
  const norm = text.replace(',', '.');
  if (!/^\d{1,9}(\.\d+)?$/.test(norm)) return { ok: false, message: def.unit === 'percent' ? 'Введите число цифрами, например 16,5.' : 'Введите число цифрами, например 2,5.' };
  if (def.unit === 'days' || def.unit === 'count') {
    if (norm.includes('.')) return { ok: false, message: def.unit === 'days' ? 'Введите целое число дней.' : 'Введите целое число.' };
  } else {
    const decimals = norm.includes('.') ? norm.split('.')[1].length : 0;
    if (decimals > MAX_DECIMALS[def.unit]) return { ok: false, message: `После запятой можно ввести не больше ${MAX_DECIMALS[def.unit]} знаков.` };
  }
  const value = D(norm);
  if ((def.min !== undefined && value.lt(def.min)) || (def.max !== undefined && value.gt(def.max))) {
    return { ok: false, message: `Значение должно быть от ${fmtBound(def.min ?? 0)} до ${fmtBound(def.max ?? 0)}${UNIT_WORD[def.unit]}.` };
  }
  switch (def.unit) {
    case 'percent': return { ok: true, raw: value.div(100), shown: value };
    case 'billions': return { ok: true, raw: value.times(BILLION), shown: value };
    default: return { ok: true, raw: Number(norm), shown: value }; // float-ok: целое число дней или штук, не деньги
  }
}

// ---------------------------------------------------------------- открытый интерфейс

/** Все параметры каталога с текущим и стандартным значением. */
export function describeSettings(cfg: GameConfig): SettingView[] {
  const base = defaultConfig();
  return SETTINGS.map((def) => {
    const now = getRaw(cfg, def.path);
    const std = getRaw(base, def.path);
    const same = Decimal.isDecimal(now) ? (now as Decimal).eq(std as Decimal) : now === std;
    return { ...def, value: show(def, now), defaultValue: show(def, std), changed: !same };
  });
}

const PAIRS: { lo: string; hi: string; message: string }[] = [
  ...TERMS.map(([key]) => ({ lo: `limits.terms.${key}.min`, hi: `limits.terms.${key}.max`, message: 'Самый короткий срок не может быть больше самого длинного.' })),
  { lo: 'riskThresholds.concentrationMedium', hi: 'riskThresholds.concentrationHigh', message: 'Порог среднего риска не может быть выше порога высокого.' },
  { lo: 'riskThresholds.lossMedium', hi: 'riskThresholds.lossHigh', message: 'Порог среднего риска не может быть выше порога высокого.' },
];

/**
 * Применяет пакет изменений «всё или ничего»: при любой ошибке настройки не меняются, а возвращаются все ошибки.
 * Исходный объект не изменяется. Значения, равные текущим, изменением не считаются.
 */
export function applySettings(
  cfg: GameConfig,
  changes: Record<string, string>,
): { ok: true; config: GameConfig; applied: AppliedChange[] } | { ok: false; errors: SettingError[] } {
  const errors: SettingError[] = [];
  const parsed: { def: SettingDef; raw: Raw }[] = [];
  for (const path of Object.keys(changes)) {
    const def = BY_PATH.get(path);
    if (!def) { errors.push({ path, message: 'Такого параметра нет.' }); continue; }
    const r = parseSettingValue(def, changes[path]);
    if (!r.ok) { errors.push({ path, message: r.message }); continue; }
    parsed.push({ def, raw: r.raw });
  }
  if (errors.length) return { ok: false, errors };

  let next = cfg;
  const applied: AppliedChange[] = [];
  for (const { def, raw } of parsed) {
    const now = getRaw(next, def.path);
    const same = Decimal.isDecimal(now) ? (now as Decimal).eq(raw as Decimal) : now === raw;
    if (same) continue;
    applied.push({ path: def.path, label: def.label, from: show(def, now), to: show(def, raw) });
    next = setRaw(next, def.path, raw);
  }
  for (const pair of PAIRS) {
    if (!applied.some((a) => a.path === pair.lo || a.path === pair.hi)) continue;
    const lo = getRaw(next, pair.lo);
    const hi = getRaw(next, pair.hi);
    const bad = Decimal.isDecimal(lo) ? (lo as Decimal).gt(hi as Decimal) : (lo as number) > (hi as number);
    if (bad) errors.push({ path: applied.some((a) => a.path === pair.lo) ? pair.lo : pair.hi, message: pair.message });
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, config: next, applied };
}

/**
 * Минимальное различие между настройками: `mergeConfig(base, configDiff(base, next))` даёт `next`.
 * Массивы (ставки по бакетам) попадают целиком: mergeConfig накладывает их по позициям.
 */
export function configDiff(base: GameConfig, next: GameConfig): Record<string, unknown> {
  const rec = (a: unknown, b: unknown): unknown => {
    if (Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b) ? undefined : b;
    if (b !== null && typeof b === 'object') {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(b as object)) {
        const d = rec((a as Record<string, unknown> | undefined)?.[key], (b as Record<string, unknown>)[key]);
        if (d !== undefined) out[key] = d;
      }
      return Object.keys(out).length ? out : undefined;
    }
    return a === b ? undefined : b;
  };
  return (rec(configToJson(base), configToJson(next)) as Record<string, unknown> | undefined) ?? {};
}
