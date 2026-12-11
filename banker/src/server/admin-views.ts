import { findGaps, forecastCash } from '../engine/calendar';
import { dashboard } from '../engine/dashboard';
import { balanceOf } from '../engine/ledger';
import { computeNorms } from '../engine/norms';
import type { BankState, Day, GameContext } from '../engine/types';
import { D } from '../engine/money';
import { dayLabel, formatPercent, formatSum, plural } from '../lib/format';
import type { AdminBankRow, JournalGroup, TrafficLevel } from '../lib/admin-types';
import { m } from './views';

/**
 * Светофор банка для преподавателя: красный — лицензия отозвана, или кассовый разрыв в ближайшие 7 дней (включая сегодня),
 * или два нарушения и больше; жёлтый — одно нарушение или разрыв позже; иначе зелёный.
 */
export function trafficOf(p: { revoked: boolean; gapDay: Day | null; today: Day; violations: number }): TrafficLevel {
  if (p.revoked || p.violations >= 2 || (p.gapDay !== null && p.gapDay <= p.today + 6)) return 'red';
  if (p.violations === 1 || p.gapDay !== null) return 'yellow';
  return 'green';
}

/** Таблица всех банков игры: те же функции и те же цифры, что на экранах игрока. */
export function buildAdminBanks(banks: BankState[], ctx: GameContext): AdminBankRow[] {
  return banks.map((bank) => {
    const kpis = dashboard(bank, ctx).kpis;
    const kpi = (key: string) => m(kpis.find((k) => k.key === key)!.value);
    const norms = computeNorms(bank, ctx);
    const gap = findGaps(forecastCash(bank, ctx, ctx.day, ctx.totalDays))[0] ?? null;
    const violations = norms.filter((n) => !n.ok).length;
    return {
      id: bank.id, name: bank.name, status: bank.status,
      traffic: trafficOf({ revoked: bank.status === 'revoked', gapDay: gap ? gap.startDay : null, today: ctx.day, violations }),
      capital: kpi('equity'), monthProfit: kpi('month_profit'), totalProfit: kpi('total_profit'),
      deposits: kpi('deposits'), loans: kpi('loans'), freeCash: kpi('free_cash'),
      violations, fines: m(balanceOf(bank, 'EXP_FINES')),
      nextGap: gap ? { day: gap.startDay, dayLabel: dayLabel(gap.startDay, ctx.config.daysInMonth), shortfall: m(gap.shortfallByDay[0].shortfall) } : null,
      norms: norms.map((n) => ({ key: n.key, label: n.label, ok: n.ok })),
      bot: null,
    };
  });
}

// ---------------------------------------------------------------- описание событий

export interface EventNames { banks: Map<string, string>; borrowers: Map<string, string> }

const NBSP = '\u00a0';
const safeDec = (v: unknown) => { try { return typeof v === 'string' || typeof v === 'number' ? D(v) : null; } catch { return null; } };
const groupDigits = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);

/**
 * Название и понятное описание события для списка «Проведённые события». Параметры берутся из записи в базе
 * (деньги и ставки — строки), поэтому мусор в них не должен ломать страницу: вместо числа подставляется общая фраза.
 */
export function describeEvent(type: string, params: Record<string, unknown> | null, names: EventNames): { title: string; description: string } {
  const p: Record<string, unknown> = params && typeof params === 'object' ? params : {};
  const bank = (id: unknown) => `«${typeof id === 'string' ? names.banks.get(id) ?? 'удалённый банк' : 'удалённый банк'}»`;
  const banks = (ids: unknown) => (Array.isArray(ids) ? ids : []).map(bank);
  const borrower = (id: unknown) => `«${typeof id === 'string' ? names.borrowers.get(id) ?? id : '?'}»`;
  const inBanks = (ids: unknown) => { const l = banks(ids); return l.length === 1 ? `банка ${l[0]}` : l.length ? `банков ${l.join(', ')}` : 'выбранных банков'; };
  const pct = (v: unknown, digits = 2) => { const d = safeDec(v); return d ? formatPercent(d.abs(), digits) : null; };

  switch (type) {
    case 'mass_withdrawal':
      return { title: 'Массовое снятие вкладов', description: `Массовое снятие: ${pct(p.share) ?? 'часть'} вкладов у ${inBanks(p.bankIds)}` };
    case 'borrower_default':
      return { title: 'Дефолт заёмщика', description: `Заёмщик ${borrower(p.borrowerId)} перестал платить по кредитам` };
    case 'crisis': {
      const sev = typeof p.severity === 'number' ? p.severity : 0;
      return { title: 'Экономический кризис', description: `Экономический кризис (сила ${sev} из 3): ставки растут, вклады привлекать труднее, у части заёмщиков ухудшается рейтинг` };
    }
    case 'rate_hike': {
      const d = safeDec(p.deltaRate);
      const how = d && d.isNegative() ? 'снизились' : 'выросли';
      return { title: 'Изменение ставок', description: `Ставки в экономике ${how} на ${pct(p.deltaRate) ?? 'несколько процентов'} годовых` };
    }
    case 'fx_change': {
      const d = safeDec(p.newRate);
      return { title: 'Изменение курса доллара', description: d ? `Курс доллара установлен на ${groupDigits(d.toFixed(0))} сумов` : 'Курс доллара изменён' };
    }
    case 'big_depositor': {
      const amount = safeDec(p.amount);
      const term = typeof p.termDays === 'number' ? p.termDays : null;
      return {
        title: 'Крупный вкладчик',
        description: `Банку ${bank(p.bankId)} предложен вклад ${amount ? formatSum(amount) : 'крупной суммы'}`
          + (term !== null ? ` на ${term} ${plural(term, 'дн.', 'дн.', 'дн.')}` : '') + (pct(p.rate) ? ` под ${pct(p.rate)} годовых` : '')
          + (typeof p.expiresDay === 'number' ? `, предложение действует до дня ${p.expiresDay}` : ''),
      };
    }
    case 'early_repayment': {
      const who = Array.isArray(p.bankIds) ? `банк${p.bankIds.length === 1 ? 'у' : 'ам'} ${banks(p.bankIds).join(', ')}` : 'всем банкам';
      return { title: 'Досрочное погашение', description: `Заёмщик ${borrower(p.borrowerId)} досрочно вернул кредиты ${who}` };
    }
    case 'inspection': {
      const l = banks(p.bankIds);
      return { title: 'Проверка регулятора', description: `Внеплановая проверка регулятора: ${l.length === 1 ? 'банк' : 'банки'} ${l.join(', ')}` };
    }
    default:
      return { title: 'Событие', description: 'Событие неизвестного вида' };
  }
}

// ---------------------------------------------------------------- журнал операций

type KindGroup = Exclude<JournalGroup, 'all'>;

/** Русское название и группа каждого вида проводки. Новый вид проводки в движке обязан появиться здесь (это проверяет тест). */
export const JOURNAL_KINDS: Record<string, { label: string; group: KindGroup }> = {
  // операции игроков
  open_deposit_retail: { label: 'Привлечён депозит населения', group: 'player' },
  open_deposit_corp: { label: 'Привлечён депозит предприятий', group: 'player' },
  open_current_account: { label: 'Привлечены средства на текущие счета', group: 'player' },
  open_interbank_borrow: { label: 'Взят межбанковский кредит', group: 'player' },
  open_interbank_lend: { label: 'Выдан межбанковский заём', group: 'player' },
  open_bond_issue: { label: 'Выпущены облигации банка', group: 'player' },
  open_repo: { label: 'Заключено РЕПО', group: 'player' },
  open_loan: { label: 'Выдан кредит', group: 'player' },
  loan_prepay: { label: 'Досрочное погашение кредита', group: 'player' },
  buy_bond: { label: 'Куплены облигации', group: 'player' },
  sell_bond: { label: 'Продажа облигаций', group: 'player' },
  capital_injection: { label: 'Взнос акционеров в капитал', group: 'player' },
  // платежи по календарю
  repay_principal: { label: 'Возврат основного долга банком', group: 'payments' },
  receive_principal: { label: 'Получен возврат основного долга', group: 'payments' },
  bond_maturity: { label: 'Погашение облигаций', group: 'payments' },
  pay_interest: { label: 'Платёж процентов', group: 'payments' },
  // штрафы
  fine_norm: { label: 'Штраф за нарушение норматива', group: 'fines' },
  fine_emergency: { label: 'Штраф за кассовый разрыв', group: 'fines' },
  fine_inspection: { label: 'Штраф по итогам проверки', group: 'fines' },
  // служебные: начисления, переоценки, резервы, расходы, события
  accrual: { label: 'Начисление процентов', group: 'system' },
  interest_writeoff: { label: 'Списание начисленных процентов', group: 'system' },
  interbank_writeoff: { label: 'Списание межбанковского займа', group: 'system' },
  loan_default: { label: 'Дефолт заёмщика', group: 'system' },
  loan_fee: { label: 'Комиссия за выдачу кредита', group: 'system' },
  loan_provision: { label: 'Резерв под ожидаемые потери', group: 'system' },
  provision_release: { label: 'Возврат резерва по кредиту', group: 'system' },
  provision_crisis: { label: 'Дополнительный резерв из-за кризиса', group: 'system' },
  mark_bond: { label: 'Переоценка облигаций', group: 'system' },
  fx_revaluation: { label: 'Валютная переоценка', group: 'system' },
  opex_accrual: { label: 'Начисление расходов на содержание банка', group: 'system' },
  opex_payment: { label: 'Оплата расходов на содержание банка', group: 'system' },
  mass_withdrawal: { label: 'Массовое снятие вкладов', group: 'system' },
  open_emergency: { label: 'Аварийный кредит регулятора', group: 'system' },
  setup_capital: { label: 'Уставный капитал', group: 'system' },
  setup_close: { label: 'Открывающие остатки', group: 'system' },
};

export const kindLabel = (kind: string): string => JOURNAL_KINDS[kind]?.label ?? 'Служебная операция';
/** Группа вида проводки; незнакомый вид считается служебным. */
export const groupOfKind = (kind: string): KindGroup => JOURNAL_KINDS[kind]?.group ?? 'system';
/** Виды проводок группы (для «служебных» — все остальные, поэтому вызывающий берёт «не из других групп»). */
export const kindsOfGroup = (group: Exclude<KindGroup, 'system'>): string[] => Object.keys(JOURNAL_KINDS).filter((k) => JOURNAL_KINDS[k].group === group);
