'use client';

import { useId, useState } from 'react';
import type { SettingView } from '@/lib/admin-types';

const UNIT_TEXT: Record<SettingView['unit'], string> = { percent: '%', billions: 'млрд сумов', days: 'дней', count: '', mode: '' };
const MODE_WORD: Record<string, string> = { allow: 'разрешено', forbid: 'запрещено' };

/** Значение с единицей для показа: «15%», «200 млрд сумов», «30 дн.», «разрешено». */
export function withUnit(unit: SettingView['unit'], value: string): string {
  switch (unit) {
    case 'percent': return `${value}%`;
    case 'billions': return `${value} млрд сумов`;
    case 'days': return `${value} дн.`;
    case 'mode': return MODE_WORD[value] ?? value;
    default: return value;
  }
}

/**
 * Одно поле настройки: подпись, ввод с единицей, значение по умолчанию и пометка «изменено», пояснение «Что это значит?»,
 * кнопка возврата к значению по умолчанию. Ошибка стоит под полем и связана с ним для программ чтения с экрана.
 */
export function SettingField({ s, value, pending, error, disabled, onChange, onReset }: {
  s: SettingView; value: string; pending: boolean; error?: string; disabled?: boolean; onChange: (v: string) => void; onReset: () => void;
}) {
  const [help, setHelp] = useState(false);
  const uid = useId();
  const id = `s-${s.path}`;
  const note = `${uid}-help`;
  const unit = UNIT_TEXT[s.unit];
  return (
    <div className="card soft setting" data-setting={s.path}>
      <label htmlFor={id}>{s.label}</label>
      <div className="row nowrap">
        {s.unit === 'mode' ? (
          <select id={id} name={s.path} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}
            aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}>
            <option value="allow">Разрешено: банк может нарушить норматив и заплатить штраф</option>
            <option value="forbid">Запрещено: такие операции блокируются</option>
          </select>
        ) : (
          <input id={id} name={s.path} type="text" inputMode="decimal" value={value} disabled={disabled} autoComplete="off"
            onChange={(e) => onChange(e.target.value)} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} />
        )}
        {unit && <span className="unit muted">{unit}</span>}
      </div>
      <div className="hint">
        {`По умолчанию: ${withUnit(s.unit, s.defaultValue)}`}
        {s.changed && <> <span className="badge yellow">изменено</span></>}
        {pending && <> <span className="badge neutral">не сохранено</span></>}
      </div>
      {error && <div className="error" id={`${id}-error`}>{error}</div>}
      <div className="row">
        <button type="button" className="btn link" aria-expanded={help} aria-controls={help ? note : undefined} onClick={() => setHelp((h) => !h)}>Что это значит?</button>
        {s.changed && !disabled && <button type="button" className="btn link" onClick={onReset}>Вернуть к значению по умолчанию</button>}
      </div>
      {help && <div id={note} className="help-panel" role="note">{s.help}</div>}
    </div>
  );
}
