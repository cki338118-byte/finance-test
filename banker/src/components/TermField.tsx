'use client';

import { useEffect, useId, useState } from 'react';
import { plural } from '@/lib/format';

/** Срок в днях: ползунок и поле связаны; за границы допустимого значение не выходит. */
export function TermField({ label = 'Срок', min, max, value, onChange }: {
  label?: string; min: number; max: number; value: number; onChange: (days: number) => void;
}) {
  const id = useId();
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);

  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const commit = (raw: string) => {
    const n = Number(raw);
    const next = raw.trim() !== '' && Number.isInteger(n) ? clamp(n) : value;
    setText(String(next));
    if (next !== value) onChange(next);
  };

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="row nowrap">
        <input
          id={id} type="number" inputMode="numeric" min={min} max={max} step={1} value={text}
          onChange={(e) => {
            setText(e.target.value);
            const n = Number(e.target.value);
            if (e.target.value.trim() !== '' && Number.isInteger(n) && n >= min && n <= max) onChange(n);
          }}
          onBlur={(e) => commit(e.target.value)}
        />
        <span className="muted unit" data-testid="term-text">{`${value} ${plural(value, 'день', 'дня', 'дней')}`}</span>
      </div>
      <input
        type="range" min={min} max={max} step={1} value={value} aria-label={`${label}: ползунок`}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <div className="hint row between"><span>{min}</span><span>{max}</span></div>
    </div>
  );
}
