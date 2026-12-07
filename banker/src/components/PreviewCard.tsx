'use client';

import type { ReactNode } from 'react';
import Decimal from 'decimal.js';
import type { PreviewView } from '@/lib/api-types';
import { dayLabel, formatSum } from '@/lib/format';
import { Warnings } from './Warnings';

const MAX_FLOWS = 8;

const sum = (v: string) => formatSum(new Decimal(v));
const signed = (direction: 'in' | 'out', v: string) => `${direction === 'in' ? '+' : '−'}${sum(v)}`;

/**
 * Предпросмотр операции: условия дословно, что изменится, график платежей и кнопки.
 * Подтвердить нельзя, пока идёт отправка или движок отказал — причины видны на карточке.
 */
export function PreviewCard({ preview, onConfirm, onCancel, busy = false, confirmLabel = 'Подтвердить', daysInMonth = 30, children }: {
  preview: PreviewView; onConfirm: () => void; onCancel?: () => void; busy?: boolean; confirmLabel?: string; daysInMonth?: number; children?: ReactNode;
}) {
  const rows: [string, string, string][] = [
    ['Деньги', preview.before.cash, preview.after.cash],
    ['Свободные деньги', preview.before.freeCash, preview.after.freeCash],
    ['Обязательный резерв', preview.before.reserveRequired, preview.after.reserveRequired],
    ['Прибыль за месяц', preview.before.monthProfit, preview.after.monthProfit],
  ];
  const labelOf = (key: string) => preview.after.norms.find((n) => n.key === key)?.label ?? key;
  const broken = preview.normImpact.filter((n) => n.violated);
  return (
    <section className="card preview stack" aria-live="polite">
      {preview.headline && <h3 data-testid="preview-headline">{preview.headline}</h3>}
      {children}
      {preview.blockers.map((b) => (
        <div key={b.code + b.message} className="alert danger"><span aria-hidden="true">✕ </span>{b.message}</div>
      ))}
      {preview.ok && (
        <>
          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">Что изменится</caption>
              <thead><tr><th scope="col">Что изменится</th><th scope="col">Было</th><th scope="col">Станет</th></tr></thead>
              <tbody>
                {rows.map(([name, before, after]) => (
                  <tr key={name}><th scope="row">{name}</th><td className="num">{sum(before)}</td><td className="num">{sum(after)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          {broken.map((n) => (
            <div key={n.key} className={`alert ${n.newViolation ? 'danger' : 'warn'}`}>
              <span aria-hidden="true">{n.newViolation ? '✕ ' : '⚠ '}</span>
              {`Нарушится норматив «${labelOf(n.key)}». Штраф — ${sum(n.finePerDay)} в день.`}
            </div>
          ))}
          <Warnings items={preview.warnings} />
          {preview.normImpact.length > 0 && (
            <details className="norm-impact">
              <summary>Как изменятся нормативы</summary>
              <ul>
                {preview.normImpact.map((n) => (
                  <li key={n.key}>
                    <span aria-hidden="true">{n.violated ? '✕ ' : '✓ '}</span>
                    {n.violated ? `${labelOf(n.key)}: будет нарушен, штраф — ${sum(n.finePerDay)} в день.` : `${labelOf(n.key)}: выполняется.`}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {preview.flows.length > 0 && (
            <div>
              <h4 className="plain">Платежи по этой операции</h4>
              <ul className="flows">
                {preview.flows.slice(0, MAX_FLOWS).map((f, i) => (
                  <li key={i} className="num">{`${dayLabel(f.day, daysInMonth)} · ${signed(f.direction, f.amount)} — ${f.memo}`}</li>
                ))}
              </ul>
              {preview.flows.length > MAX_FLOWS && <div className="muted small">{`…и ещё ${preview.flows.length - MAX_FLOWS}`}</div>}
            </div>
          )}
        </>
      )}
      <div className="row">
        <button type="button" className="btn primary" disabled={busy || !preview.ok} onClick={onConfirm}>
          {busy ? 'Выполняю…' : confirmLabel}
        </button>
        {onCancel && <button type="button" className="btn" disabled={busy} onClick={onCancel}>Отмена</button>}
      </div>
    </section>
  );
}
