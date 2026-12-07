'use client';

import Link from 'next/link';
import Decimal from 'decimal.js';
import { useCallback, useEffect, useState } from 'react';
import type { CalendarDay, CalendarResponse, GapOptionView, GapView } from '@/lib/api-types';
import { formatPercent, formatSum, plural } from '@/lib/format';
import { useApi } from '@/lib/client/useApi';
import { usePreview } from '@/lib/client/usePreview';
import { Chart } from '@/components/Chart';
import { HelpButton } from '@/components/HelpButton';
import { PreviewCard } from '@/components/PreviewCard';
import { StatusBadge } from '@/components/StatusBadge';
import { Tabs } from '@/components/Tabs';

type Mode = CalendarResponse['mode'];
const MODES = [{ key: 'day', label: 'День' }, { key: 'week', label: 'Неделя' }, { key: 'month', label: 'Месяц' }, { key: 'game', label: 'До конца игры' }];
const STEP: Record<Mode, number> = { day: 1, week: 7, month: 30, game: 0 };

const sum = (v: string) => formatSum(new Decimal(v));

/** Ссылка на межбанковский рынок с готовой заявкой «Нужны деньги»: сумма округляется вверх до 0,001 млрд, ставка — до сотой доли процента. */
function marketLink(o: GapOptionView): string {
  const r = o.marketRequest!;
  const amount = new Decimal(r.amount).div(1e9).toDecimalPlaces(3, Decimal.ROUND_UP).toString();
  const rate = new Decimal(r.rate).times(100).toDecimalPlaces(2, Decimal.ROUND_UP).toString();
  return `/bank/market?side=request&amount=${amount}&rate=${rate}&term=${r.termDays}`;
}

function DayCard({ d, today }: { d: CalendarDay; today: number }) {
  const negative = new Decimal(d.closing).lt(0);
  const title = <>{d.dayLabel}{d.day === today && <span className="muted"> · сегодня</span>}</>;
  if (d.lines.length === 0) {
    // день без платежей — одна компактная строка, чтобы месяц не превращался в бесконечный список
    return (
      <article className={`day quiet${negative ? ' danger' : ''}`} data-day={d.day}>
        <div><strong>{title}</strong>{' · '}<span className="muted">Платежей нет.</span>{negative && <> <StatusBadge status="red" word="денег не хватает" /></>}</div>
        <div className="small num">{`Остаток на конец дня: ${sum(d.closing)}`}</div>
      </article>
    );
  }
  return (
    <article className={`card day${negative ? ' danger' : ''}`} data-day={d.day}>
      <div className="row between">
        <h3>{title}</h3>
        {negative && <StatusBadge status="red" word="денег не хватает" />}
      </div>
      <ul className="flows">
        {d.lines.map((l, i) => <li key={i} className={`num ${l.direction}`}>{l.text}</li>)}
      </ul>
      <p className="small num">{`Остаток на конец дня: ${sum(d.closing)}`}</p>
    </article>
  );
}

/** Выбранное решение: предпросмотр с готовыми параметрами, проводится только после подтверждения. */
function OptionRunner({ option, today, onClose, onDone }: { option: GapOptionView; today: number; onClose: () => void; onDone: (headline: string) => void }) {
  // после успеха разрыв исчезает вместе с карточкой, поэтому «Готово!» показывает страница, а не карточка
  const flow = usePreview(option.input, { onDone: (r) => { onDone(r.headline); onClose(); } });
  return (
    <div className="stack runner">
      {option.executeOnDay > today && (
        <div className="alert info">{`Это решение рассчитано на ${option.executeLabel}. Если провести его раньше, проценты начнут идти раньше — предпросмотр показывает точные цифры.`}</div>
      )}
      {flow.checking && !flow.preview && <p className="muted" role="status">Считаем условия…</p>}
      {flow.error && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{flow.error}</div>}
      {flow.preview && !flow.preview.ok && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{flow.preview.blockers[0]?.message}</div>}
      {flow.notice && <div className="alert warn" role="alert"><span aria-hidden="true">⚠ </span>{flow.notice}</div>}
      {flow.preview?.ok && <PreviewCard preview={flow.preview} busy={flow.busy} onConfirm={flow.confirm} onCancel={onClose} />}
      {!flow.preview && <div><button type="button" className="btn" onClick={onClose}>Отмена</button></div>}
    </div>
  );
}

function OptionCard({ o, today, selected, onSelect, onClose, onDone }: {
  o: GapOptionView; today: number; selected: boolean; onSelect: () => void; onClose: () => void; onDone: (headline: string) => void;
}) {
  return (
    <article className={`card option${o.cheapest ? ' cheapest' : ''}`} data-option={o.kind}>
      <div className="row between">
        <h4>{o.title}</h4>
        <div className="row">
          {o.cheapest && <StatusBadge status="green" word="Самый дешёвый" />}
          {!o.executable && o.available && <span className="badge neutral">Только совет</span>}
        </div>
      </div>
      <p>{o.explain}</p>
      {o.available && (
        <>
          <p className="small">
            <strong>{`Обойдётся примерно в ${sum(o.cost)}${o.approximate ? ' (ориентировочно)' : ''}`}</strong>
            {o.rate ? ` · ставка ${formatPercent(new Decimal(o.rate))} годовых` : ''}
            {o.termDays > 0 && o.kind !== 'cut_lending' ? ` · на ${o.termDays} ${plural(o.termDays, 'день', 'дня', 'дней')}` : ''}
          </p>
          <p className="small muted">{`Прогноз прибыли к концу игры после этого решения: ${sum(o.profitAfter)}.`}</p>
        </>
      )}
      {!o.available && <p className="muted small">{o.unavailableReason}</p>}
      {o.available && o.input && !selected && <div><button type="button" className="btn primary" onClick={onSelect}>Выбрать</button></div>}
      {o.available && !o.input && o.marketRequest && <div><Link href={marketLink(o)} className="btn primary">Разместить заявку на рынке</Link></div>}
      {o.available && !o.executable && <p className="small muted">Это совет, а не операция: ничего нажимать не нужно — просто учтите его при выдаче кредитов.</p>}
      {selected && o.input && <OptionRunner option={o} today={today} onClose={onClose} onDone={onDone} />}
    </article>
  );
}

function GapBlock({ gap, today, onDone }: { gap: GapView; today: number; onDone: (headline: string) => void }) {
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <section className="alert danger stack" data-testid="gap">
      <h2>{gap.message}</h2>
      <p>
        {`Нехватка достигает ${sum(gap.maxShortfall)}. Нужно найти ${sum(gap.need)}`}
        {gap.repayDay ? ` примерно на ${gap.borrowDays} ${plural(gap.borrowDays, 'день', 'дня', 'дней')}: до ${gap.repayDay}-го дня игры, когда придут деньги.` : '.'}
      </p>
      <h3>Как закрыть нехватку — пять способов</h3>
      <div className="grid cols-2">
        {gap.options.map((o) => (
          <OptionCard
            key={o.kind} o={o} today={today} selected={selected === o.kind}
            onSelect={() => setSelected(o.kind)} onClose={() => setSelected(null)} onDone={onDone}
          />
        ))}
      </div>
    </section>
  );
}

/** «Календарь денег»: платежи по дням, остаток на конец дня, график и решения для кассовых разрывов. */
export default function CalendarPage() {
  const [mode, setMode] = useState<Mode>('month');
  const [anchor, setAnchor] = useState<number | null>(null);
  const path = `/api/bank/calendar?mode=${mode}${anchor ? `&anchor=${anchor}` : ''}`;
  const { data, error, loading, reload } = useApi<CalendarResponse>(path, { pollMs: 5000 });
  const [doneText, setDoneText] = useState<string | null>(null);
  const done = useCallback((headline: string) => { setDoneText(headline); reload(); }, [reload]);
  useEffect(() => { if (data && anchor !== null && anchor < data.today) setAnchor(null); }, [data, anchor]);

  const step = STEP[mode];
  const current = data?.anchor ?? 1;

  return (
    <div className="stack">
      <h1>Календарь денег</h1>
      <p className="muted">Что придёт на счёт и что нужно будет заплатить по дням. <HelpButton term="liquidity" label="Что такое нехватка денег?" /></p>
      <Tabs tabs={MODES} active={mode} onChange={(m) => { setMode(m as Mode); setAnchor(null); }} label="Период" />
      {step > 0 && data && (
        <div className="row">
          <button type="button" className="btn" disabled={current <= data.today} onClick={() => setAnchor(Math.max(data.today, current - step))}>← Раньше</button>
          <button type="button" className="btn" disabled={current + step > data.totalDays} onClick={() => setAnchor(current + step)}>Позже →</button>
          {anchor !== null && <button type="button" className="btn link" onClick={() => setAnchor(null)}>Сегодня</button>}
        </div>
      )}
      {loading && <p className="muted" role="status">Загружаем календарь…</p>}
      {!data && !loading && (
        <div className="card stack">
          <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{error?.message ?? 'Не удалось загрузить календарь.'}</div>
          <div><button type="button" className="btn primary" onClick={reload}>Повторить</button></div>
        </div>
      )}
      {doneText && (
        <section className="card good stack" data-testid="done">
          <h2>Готово!</h2>
          <p>{doneText}</p>
          <div><button type="button" className="btn" onClick={() => setDoneText(null)}>Закрыть</button></div>
        </section>
      )}
      {data && (
        <>
          {error && <div className="alert warn" role="status">{`Не удалось обновить календарь: ${error.message} Показаны последние полученные данные.`}</div>}
          {data.gaps.length === 0
            ? <div className="alert ok" data-testid="no-gaps"><span aria-hidden="true">✓ </span>Разрывов не предвидится: денег хватает на все платежи до конца игры.</div>
            : data.gaps.map((g) => <GapBlock key={g.startDay} gap={g} today={data.today} onDone={done} />)}
          <section className="card">
            <h2>Остаток денег на конец дня</h2>
            <Chart points={data.series} />
          </section>
          <div className="grid cols-2">
            {data.days.map((d) => <DayCard key={d.day} d={d} today={data.today} />)}
          </div>
        </>
      )}
    </div>
  );
}
