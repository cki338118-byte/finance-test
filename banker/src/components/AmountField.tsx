'use client';

import { useId } from 'react';
import Decimal from 'decimal.js';
import { formatSum } from '@/lib/format';
import { billionsToSum } from '@/lib/units';

/** Что не так с введённой суммой — простыми словами; null, если всё в порядке или поле пустое. */
export function describeAmountError(input: string): string | null {
  const t = input.trim();
  if (t === '') return null;
  if (billionsToSum(t) !== null) return null;
  if (!/^\d+(?:[.,]\d+)?$/.test(t)) return 'Введите число цифрами, например 2,5.';
  if (/[.,]\d{4,}$/.test(t)) return 'После запятой можно ввести не больше трёх знаков.';
  if (/^0+(?:[.,]0*)?$/.test(t)) return 'Сумма должна быть больше нуля.';
  return 'Такая сумма слишком велика.';
}

/** Поле суммы в миллиардах сумов: под ним сразу видно, сколько это в сумах («= 2,5 млрд сумов»). */
export function AmountField({ label, value, onChange, error, hint }: {
  label: string; value: string; onChange: (v: string) => void; error?: string | null; hint?: string;
}) {
  const id = useId();
  const sum = billionsToSum(value);
  const message = error ?? describeAmountError(value);
  const describedBy = [message ? `${id}-err` : null, sum || hint ? `${id}-hint` : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="row nowrap">
        <input
          id={id} type="text" inputMode="decimal" autoComplete="off" value={value} placeholder="например, 200"
          aria-invalid={message ? 'true' : undefined} aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
        />
        <span className="muted unit">млрд сумов</span>
      </div>
      {sum && <div id={`${id}-hint`} className="hint num" data-testid="amount-echo">{`= ${formatSum(new Decimal(sum))}`}</div>}
      {!sum && hint && <div id={`${id}-hint`} className="hint">{hint}</div>}
      {message && <div id={`${id}-err`} className="error" role="alert">{message}</div>}
    </div>
  );
}
