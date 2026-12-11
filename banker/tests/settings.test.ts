import { describe, expect, test } from 'vitest';
import Decimal from 'decimal.js';
import { configToJson, defaultConfig, mergeConfig } from '../src/engine/config';
import { D } from '../src/engine/money';
import { SETTINGS, applySettings, configDiff, describeSettings } from '../src/engine/settings';

const norm = (v: string) => D(v.replace(',', '.'));
const get = (path: string) => describeSettings(defaultConfig()).find((s) => s.path === path)!;

describe('каталог настроек', () => {
  test('каждый параметр существует в настройках по умолчанию, подписан по-русски, пути уникальны, разделов шесть', () => {
    const views = describeSettings(defaultConfig());
    expect(views).toHaveLength(SETTINGS.length);
    expect(new Set(SETTINGS.map((s) => s.path)).size).toBe(SETTINGS.length);
    expect(SETTINGS.length).toBeGreaterThanOrEqual(60);
    for (const v of views) {
      expect(v.value, v.path).toMatch(/^[\d,]+$|^(allow|forbid)$/);
      expect(v.label, v.path).toMatch(/[А-Яа-яЁё]/);
      expect(v.help.length, v.path).toBeGreaterThan(10);
      expect(v.changed, v.path).toBe(false);
      expect(v.value, v.path).toBe(v.defaultValue);
    }
    expect([...new Set(SETTINGS.map((s) => s.section))]).toEqual(['Ставки', 'Лимиты привлечения', 'Нормативы и штрафы', 'Кредиты и заёмщики', 'Регулятор', 'Пороги рисков']);
  });

  test('значения показываются в привычных единицах: проценты, млрд, дни', () => {
    expect(get('rates.repo').value).toBe('15');
    expect(get('rates.depositRetail.0.rate').value).toBe('14');
    expect(get('rates.depositCorp.1.rate').value).toBe('15');
    expect(get('rates.repoHaircut').value).toBe('5');
    expect(get('limits.minLot').value).toBe('1');
    expect(get('limits.dailyRaise.deposit_corp').value).toBe('300');
    expect(get('norms.car.limit').value).toBe('12');
    expect(get('norms.reserve.limit').value).toBe('100');
    expect(get('norms.car.mode').value).toBe('allow');
    expect(get('norms.reserve.fine.fixed').value).toBe('0,5');
    expect(get('norms.reserve.fine.pct').value).toBe('2');
    expect(get('loanTypes.corporate.fee').value).toBe('0,5');
    expect(get('loanTypes.mortgage.maxDays').value).toBe('90');
    expect(get('limits.terms.repo.max').value).toBe('30');
    expect(get('rates.repo').unit).toBe('percent');
    expect(get('limits.minLot').unit).toBe('billions');
    expect(get('limits.terms.repo.max').unit).toBe('days');
    expect(get('norms.car.mode').unit).toBe('mode');
  });
});

describe('применение настроек', () => {
  test('новое значение попадает в настройки, исходные настройки не меняются, описание изменения понятно', () => {
    const cfg = defaultConfig();
    const r = applySettings(cfg, { 'rates.repo': '16,5', 'limits.dailyRaise.deposit_retail': '250', 'norms.car.mode': 'forbid' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.config.rates.repo.eq('0.165')).toBe(true);
    expect(r.config.limits.dailyRaise.deposit_retail.eq(D('250').times(1e9))).toBe(true);
    expect(r.config.norms.car.mode).toBe('forbid');
    expect(cfg.rates.repo.eq('0.15')).toBe(true);
    expect(cfg.norms.car.mode).toBe('allow');
    const repo = r.applied.find((a) => a.path === 'rates.repo')!;
    expect(repo).toEqual({ path: 'rates.repo', label: get('rates.repo').label, from: '15', to: '16,5' });
    expect(describeSettings(r.config).find((s) => s.path === 'rates.repo')).toMatchObject({ value: '16,5', defaultValue: '15', changed: true });
  });

  test('точка и запятая равнозначны, пробелы по краям игнорируются, то же значение — не изменение', () => {
    const a = applySettings(defaultConfig(), { 'rates.repo': ' 16.5 ' });
    expect(a.ok && a.config.rates.repo.eq('0.165')).toBe(true);
    const same = applySettings(defaultConfig(), { 'rates.repo': '15' });
    expect(same.ok && same.applied).toEqual([]);
  });

  test('ставка по бакету депозита меняется отдельно, остальные бакеты остаются', () => {
    const r = applySettings(defaultConfig(), { 'rates.depositRetail.0.rate': '13,5' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.config.rates.depositRetail[0].rate.eq('0.135')).toBe(true);
    expect(r.config.rates.depositRetail[0].upToDays).toBe(30);
    expect(r.config.rates.depositRetail[1].rate.eq('0.16')).toBe(true);
  });

  const bad: [string, string, string, RegExp][] = [
    ['неизвестный параметр', 'rates.nothing', '5', /Такого параметра нет/],
    ['служебное имя', '__proto__', '5', /Такого параметра нет/],
    ['не число', 'rates.repo', 'abc', /число/],
    ['пусто', 'rates.repo', '', /число/],
    ['экспонента', 'rates.repo', '1e9', /число/],
    ['бесконечность', 'rates.repo', 'Infinity', /число/],
    ['минус', 'rates.repo', '-1', /число/],
    ['ставка 100%', 'rates.repo', '100', /от 0 до 99/],
    ['ставка больше допустимой', 'rates.repo', '250', /от 0 до 99/],
    ['минимальный лот ноль', 'limits.minLot', '0', /от 0,001/],
    ['капитал 1000%', 'norms.car.limit', '1000', /от 0 до 100/],
    ['огромная строка', 'rates.repo', '9'.repeat(10_000), /число/],
    ['режим не из списка', 'norms.car.mode', 'maybe', /разрешено|запрещено/],
    ['слишком много знаков у процентов', 'rates.repo', '16,12345', /знак/],
    ['слишком много знаков у млрд', 'limits.minLot', '1,2345', /знак/],
    ['дни дробью', 'loanTypes.mortgage.maxDays', '30,5', /целое/],
    ['дни ноль', 'loanTypes.mortgage.maxDays', '0', /от 1/],
  ];
  test.each(bad)('отказ: %s — с названием поля и русским текстом', (_n, path, value, message) => {
    const r = applySettings(defaultConfig(), { [path]: value });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0].path).toBe(path);
    expect(r.errors[0].message).toMatch(message);
    expect(r.errors[0].message).toMatch(/[А-Яа-яЁё]/);
  });

  test('перекрёстные проверки: минимальный срок не больше максимального; средний порог не выше высокого', () => {
    const t = applySettings(defaultConfig(), { 'limits.terms.deposit_retail.min': '90' });
    expect(t.ok).toBe(false);
    if (!t.ok) expect(t.errors[0].path).toBe('limits.terms.deposit_retail.min');
    const both = applySettings(defaultConfig(), { 'limits.terms.deposit_retail.min': '90', 'limits.terms.deposit_retail.max': '120' });
    expect(both.ok).toBe(true);
    const th = applySettings(defaultConfig(), { 'riskThresholds.concentrationMedium': '40' });
    expect(th.ok).toBe(false);
    if (!th.ok) expect(th.errors[0].path).toBe('riskThresholds.concentrationMedium');
  });

  test('всё или ничего: одно неверное значение отменяет весь пакет', () => {
    const cfg = defaultConfig();
    const before = JSON.stringify(configToJson(cfg));
    const r = applySettings(cfg, { 'rates.repo': '16', 'rates.fxDeposit': 'абв', 'norms.car.limit': '13' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.map((e) => e.path)).toEqual(['rates.fxDeposit']);
    expect(JSON.stringify(configToJson(cfg))).toBe(before);
  });

  test('несколько ошибок сразу — все названы', () => {
    const r = applySettings(defaultConfig(), { 'rates.repo': 'x', 'norms.car.limit': '-3', 'nothing': '1' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.map((e) => e.path).sort()).toEqual(['norms.car.limit', 'nothing', 'rates.repo']);
  });
});

describe('различие с настройками по умолчанию', () => {
  test('пустое изменение — пустое различие; mergeConfig возвращает ту же настройку', () => {
    expect(configDiff(defaultConfig(), defaultConfig())).toEqual({});
  });

  test('различие содержит только изменённое, а mergeConfig(по умолчанию, различие) даёт ту же настройку', () => {
    const r = applySettings(defaultConfig(), { 'rates.repo': '16,5', 'norms.car.fine.pct': '3', 'rates.depositCorp.0.rate': '12' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const diff = configDiff(defaultConfig(), r.config) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(Object.keys(diff).sort()).toEqual(['norms', 'rates']);
    expect(Object.keys(diff.rates).sort()).toEqual(['depositCorp', 'repo']);
    expect(diff.rates.depositCorp).toHaveLength(2); // массив — целиком: mergeConfig накладывает массивы по позициям
    expect(diff.norms.car.fine).toEqual({ pct: '0.03' });
    const merged = mergeConfig(defaultConfig(), JSON.parse(JSON.stringify(diff)));
    expect(JSON.stringify(configToJson(merged))).toBe(JSON.stringify(configToJson(r.config)));
    expect(merged.rates.depositCorp[1].rate instanceof Decimal).toBe(true);
  });
});

describe('круговой обход', () => {
  test('200 случайных наборов допустимых значений: описание показывает то, что задали', () => {
    let seed = 12345;
    const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
    const skip = (p: string) => p.startsWith('limits.terms.') || p.startsWith('riskThresholds.concentration') || p.startsWith('riskThresholds.loss');
    const pool = SETTINGS.filter((s) => !skip(s.path));
    for (let round = 0; round < 200; round++) {
      const changes: Record<string, string> = {};
      for (const s of pool.filter(() => rnd() < 0.15)) {
        if (s.unit === 'mode') { changes[s.path] = rnd() < 0.5 ? 'allow' : 'forbid'; continue; }
        const lo = s.min ?? 0; const hi = s.max ?? lo + 100;
        const decimals = s.unit === 'percent' ? 4 : s.unit === 'billions' ? 3 : 0;
        const v = lo + Math.floor(rnd() * (hi - lo) * 10 ** decimals) / 10 ** decimals;
        changes[s.path] = v.toFixed(decimals).replace('.', ','); // toFixed убирает «хвосты» чисел с плавающей точкой
      }
      const r = applySettings(defaultConfig(), changes);
      expect(r.ok, JSON.stringify(changes)).toBe(true);
      if (!r.ok) return;
      const back = describeSettings(r.config);
      for (const [path, value] of Object.entries(changes)) {
        const shown = back.find((b) => b.path === path)!.value;
        if (value === 'allow' || value === 'forbid') expect(shown).toBe(value);
        else expect(norm(shown).eq(norm(value)), `${path}: задано ${value}, показано ${shown}`).toBe(true);
      }
      const diff = configDiff(defaultConfig(), r.config);
      expect(JSON.stringify(configToJson(mergeConfig(defaultConfig(), JSON.parse(JSON.stringify(diff)))))).toBe(JSON.stringify(configToJson(r.config)));
    }
  });
});
