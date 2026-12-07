'use client';

import { useState, type ReactNode } from 'react';
import { api } from '@/lib/client/api';
import { plural } from '@/lib/format';
import { ConfirmDialog } from './ConfirmDialog';
import { adminErrorText } from './errors';

export interface EventContext {
  gameId: string; day: number; fxRate: string;
  banks: { id: string; name: string }[];
  borrowers: { id: string; name: string; rating: string }[];
}

export type EventType = 'mass_withdrawal' | 'borrower_default' | 'crisis' | 'rate_hike' | 'fx_change' | 'big_depositor' | 'early_repayment' | 'inspection';

export const EVENT_SPECS: { type: EventType; title: string; blurb: string; global: boolean }[] = [
  { type: 'mass_withdrawal', title: 'Массовое снятие вкладов', global: false, blurb: 'Клиенты внезапно забирают часть вкладов из выбранных банков. Банку придётся быстро искать деньги.' },
  { type: 'borrower_default', title: 'Дефолт заёмщика', global: true, blurb: 'Заёмщик перестаёт платить. Банки, выдавшие ему кредиты, теряют часть денег, а новых кредитов он больше не берёт.' },
  { type: 'crisis', title: 'Экономический кризис', global: true, blurb: 'Ставки растут, вклады привлекать труднее, у части заёмщиков ухудшается рейтинг. Чем тяжелее кризис, тем сильнее удар.' },
  { type: 'rate_hike', title: 'Изменение ставок', global: true, blurb: 'Центральный банк меняет ставки: облигации дорожают или дешевеют, а новые деньги становятся дороже или дешевле.' },
  { type: 'fx_change', title: 'Изменение курса доллара', global: true, blurb: 'Курс доллара меняется. У банков с валютными сделками появляется прибыль или убыток от переоценки.' },
  { type: 'big_depositor', title: 'Крупный вкладчик', global: false, blurb: 'Крупная компания предлагает выбранному банку большой вклад. Банк может принять предложение или отказаться.' },
  { type: 'early_repayment', title: 'Досрочное погашение кредита', global: false, blurb: 'Заёмщик возвращает кредит раньше срока: банк получает деньги, но теряет будущие проценты.' },
  { type: 'inspection', title: 'Проверка регулятора', global: false, blurb: 'Регулятор проверяет выбранные банки и штрафует за нарушенные нормативы. Штраф выше обычного.' },
];

/** Число, введённое словами пользователя («2,5», «-1»): целое или с ограниченным числом знаков, в границах. */
function numberOk(text: string, o: { min: number; max: number; decimals: number; int?: boolean; nonZero?: boolean }): boolean {
  const t = text.trim().replace(',', '.');
  if (!/^-?\d{1,9}(\.\d+)?$/.test(t)) return false;
  if (o.int && t.includes('.')) return false;
  if ((t.split('.')[1] ?? '').length > o.decimals) return false;
  const n = Number(t);
  return n >= o.min && n <= o.max && !(o.nonZero && n === 0);
}

type Errors = Record<string, string>;

/** Проверка до отправки (те же границы, что на сервере): ошибки по полям, чтобы они стояли у нужного поля. */
function validate(type: EventType, v: Record<string, string>, banks: string[], ctx: EventContext): Errors {
  const e: Errors = {};
  const noBanks = () => { if (banks.length === 0) e.bankIds = 'Выберите хотя бы один банк.'; };
  switch (type) {
    case 'mass_withdrawal':
      if (!numberOk(v.share, { min: 1, max: 100, decimals: 2 })) e.share = 'Доля вкладов — число от 1 до 100 (проценты).';
      noBanks();
      break;
    case 'borrower_default': if (!v.borrowerId) e.borrowerId = 'Выберите заёмщика.'; break;
    case 'crisis': break;
    case 'rate_hike': if (!numberOk(v.deltaPercent, { min: -10, max: 10, decimals: 2, nonZero: true })) e.deltaPercent = 'Изменение ставок — число от −10 до 10, но не ноль.'; break;
    case 'fx_change': if (!numberOk(v.newRate, { min: 1000, max: 1_000_000, decimals: 2 })) e.newRate = 'Курс доллара — число от 1 000 до 1 000 000 сумов.'; break;
    case 'big_depositor':
      if (!v.bankId) e.bankId = 'Выберите банк.';
      if (!numberOk(v.amountBn, { min: 0.001, max: 10_000, decimals: 3 })) e.amountBn = 'Сумма вклада — больше нуля и не больше 10 000 млрд сумов.';
      if (!numberOk(v.termDays, { min: 7, max: 60, decimals: 0, int: true })) e.termDays = 'Срок вклада — целое число дней от 7 до 60.';
      if (!numberOk(v.ratePercent, { min: 0.01, max: 99, decimals: 2 })) e.ratePercent = 'Ставка — число от 0,01 до 99 процентов годовых.';
      if (!numberOk(v.expiresDay, { min: ctx.day, max: ctx.day + 365, decimals: 0, int: true })) e.expiresDay = `День, до которого действует предложение, — целое число не меньше текущего (${ctx.day}).`;
      break;
    case 'early_repayment':
      if (!v.borrowerId) e.borrowerId = 'Выберите заёмщика.';
      noBanks();
      break;
    case 'inspection': noBanks(); break;
  }
  return e;
}

/** Тело запроса: проценты, млрд и дни — как ввёл преподаватель; серверная проверка строгая и вернёт понятный отказ. */
function body(type: EventType, v: Record<string, string>, banks: string[], ctx: EventContext): Record<string, unknown> {
  const all = banks.length === ctx.banks.length;
  switch (type) {
    case 'mass_withdrawal': return { type, share: v.share.trim(), bankIds: banks };
    case 'borrower_default': return { type, borrowerId: v.borrowerId };
    case 'crisis': return { type, severity: Number(v.severity) };
    case 'rate_hike': return { type, deltaPercent: v.deltaPercent.trim() };
    case 'fx_change': return { type, newRate: v.newRate.trim() };
    case 'big_depositor': return { type, bankId: v.bankId, amountBn: v.amountBn.trim(), termDays: Number(v.termDays), ratePercent: v.ratePercent.trim(), expiresDay: Number(v.expiresDay) };
    case 'early_repayment': return all ? { type, borrowerId: v.borrowerId } : { type, borrowerId: v.borrowerId, bankIds: banks };
    case 'inspection': return { type, bankIds: banks };
  }
}

function initial(type: EventType, ctx: EventContext): Record<string, string> {
  switch (type) {
    case 'mass_withdrawal': return { share: '10' };
    case 'borrower_default': return { borrowerId: '' };
    case 'crisis': return { severity: '2' };
    case 'rate_hike': return { deltaPercent: '2' };
    case 'fx_change': return { newRate: ctx.fxRate };
    case 'big_depositor': return { bankId: '', amountBn: '20', termDays: '30', ratePercent: '18', expiresDay: String(ctx.day + 2) };
    case 'early_repayment': return { borrowerId: '' };
    case 'inspection': return {};
  }
}

function Field({ id, label, error, hint, children }: { id: string; label: string; error?: string; hint?: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error ? <div className="error" id={`${id}-error`}>{error}</div> : hint ? <div className="hint">{hint}</div> : null}
    </div>
  );
}

function BankPicker({ type, banks, value, onChange, disabled, error }: {
  type: string; banks: EventContext['banks']; value: string[]; onChange: (v: string[]) => void; disabled: boolean; error?: string;
}) {
  const all = banks.length > 0 && value.length === banks.length;
  const toggle = (id: string, on: boolean) => onChange(on ? [...value, id] : value.filter((x) => x !== id));
  return (
    <fieldset className="field" aria-describedby={error ? `${type}-bankIds-error` : undefined}>
      <legend>Банки</legend>
      <label className="choice"><input type="checkbox" checked={all} disabled={disabled} onChange={(e) => onChange(e.target.checked ? banks.map((b) => b.id) : [])} /><span>Все банки</span></label>
      {banks.map((b) => (
        <label key={b.id} className="choice"><input type="checkbox" checked={value.includes(b.id)} disabled={disabled} onChange={(e) => toggle(b.id, e.target.checked)} /><span>{b.name}</span></label>
      ))}
      {error && <div className="error" id={`${type}-bankIds-error`}>{error}</div>}
    </fieldset>
  );
}

/**
 * Карточка одного события: простое описание, поля параметров, «Применить» с подтверждением. Событие — действие преподавателя,
 * поэтому повторное нажатие применяет его ещё раз; пока запрос идёт, кнопка заблокирована.
 */
export function EventForm({ type, ctx, disabled, onApplied }: { type: EventType; ctx: EventContext; disabled: boolean; onApplied: () => void }) {
  const spec = EVENT_SPECS.find((s) => s.type === type)!;
  const [v, setV] = useState<Record<string, string>>(() => initial(type, ctx));
  const [banks, setBanks] = useState<string[]>(() => (type === 'early_repayment' ? ctx.banks.map((b) => b.id) : []));
  const [errors, setErrors] = useState<Errors>({});
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const set = (name: string, value: string) => { setV((x) => ({ ...x, [name]: value })); setErrors((er) => { const { [name]: _gone, ...rest } = er; return rest; }); setDone(null); setFailure(null); };
  const id = (name: string) => `${type}-${name}`;
  const text = (name: string, label: string, hint?: string) => (
    <Field id={id(name)} label={label} error={errors[name]} hint={hint}>
      <input id={id(name)} name={name} type="text" inputMode="decimal" value={v[name]} disabled={disabled} autoComplete="off"
        onChange={(e) => set(name, e.target.value)} aria-invalid={errors[name] ? true : undefined} aria-describedby={errors[name] ? `${id(name)}-error` : undefined} />
    </Field>
  );
  const select = (name: string, label: string, options: { value: string; label: string }[], placeholder?: string) => (
    <Field id={id(name)} label={label} error={errors[name]}>
      <select id={id(name)} name={name} value={v[name]} disabled={disabled} onChange={(e) => set(name, e.target.value)}
        aria-invalid={errors[name] ? true : undefined} aria-describedby={errors[name] ? `${id(name)}-error` : undefined}>
        {placeholder && <option value="">{placeholder}</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </Field>
  );
  const picker = (
    <BankPicker type={type} banks={ctx.banks} value={banks} disabled={disabled} error={errors.bankIds}
      onChange={(next) => { setBanks(next); setErrors((er) => { const { bankIds: _gone, ...rest } = er; return rest; }); setDone(null); setFailure(null); }} />
  );
  const borrowers = ctx.borrowers.map((b) => ({ value: b.id, label: `${b.name} (рейтинг ${b.rating})` }));
  const bankOptions = ctx.banks.map((b) => ({ value: b.id, label: b.name }));

  function ask() {
    const found = validate(type, v, banks, ctx);
    setErrors(found);
    setDone(null);
    setFailure(null);
    if (Object.keys(found).length === 0) setConfirm(true);
  }

  async function run() {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api<{ newsCount: number }>(`/api/admin/games/${ctx.gameId}/events`, { method: 'POST', body: body(type, v, banks, ctx) });
      setDone(`Готово: игроки получили ${r.newsCount} ${plural(r.newsCount, 'новость', 'новости', 'новостей')}.`);
      onApplied();
    } catch (e) {
      setFailure(adminErrorText(e));
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }

  return (
    <article className="card stack" data-event={type} aria-labelledby={id('title')}>
      <h2 id={id('title')}>{spec.title}</h2>
      <p className="muted">{spec.blurb}</p>
      {type === 'mass_withdrawal' && <>{text('share', 'Доля вкладов, %', 'Какую часть вкладов заберут клиенты: от 1 до 100.')}{picker}</>}
      {type === 'borrower_default' && select('borrowerId', 'Заёмщик', borrowers, 'Выберите заёмщика')}
      {type === 'crisis' && select('severity', 'Сила кризиса', [{ value: '1', label: '1 — лёгкий' }, { value: '2', label: '2 — средний' }, { value: '3', label: '3 — тяжёлый' }])}
      {type === 'rate_hike' && text('deltaPercent', 'На сколько пунктов изменить ставки', 'Плюс — ставки растут, минус — падают. От −10 до 10.')}
      {type === 'fx_change' && text('newRate', 'Новый курс доллара, сумов', 'В поле стоит текущий курс.')}
      {type === 'big_depositor' && (
        <>
          {select('bankId', 'Банк', bankOptions, 'Выберите банк')}
          {text('amountBn', 'Сумма вклада, млрд сумов')}
          {text('termDays', 'Срок, дней', 'От 7 до 60.')}
          {text('ratePercent', 'Ставка, % годовых')}
          {text('expiresDay', 'Предложение действует до дня', `Сейчас день ${ctx.day}.`)}
        </>
      )}
      {type === 'early_repayment' && <>{select('borrowerId', 'Заёмщик', borrowers, 'Выберите заёмщика')}{picker}</>}
      {type === 'inspection' && picker}

      {failure && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{failure}</div>}
      {done && <div className="alert ok" role="status" data-testid="event-result"><span aria-hidden="true">✓ </span>{done}</div>}
      <div><button type="button" className="btn primary" disabled={disabled || busy} onClick={ask}>Применить</button></div>

      {confirm && (
        <ConfirmDialog title={`Применить событие «${spec.title}»?`} confirmLabel="Применить" busy={busy} onCancel={() => setConfirm(false)} onConfirm={run}>
          <p>{spec.global ? 'Это изменит всех игроков игры.' : 'Это изменит всех выбранных игроков.'} Отменить действие нельзя.</p>
        </ConfirmDialog>
      )}
    </article>
  );
}
