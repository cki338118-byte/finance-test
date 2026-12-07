import type { AppliedChange, SettingView, SettingsLogRow } from '@/lib/admin-types';
import { withUnit } from './SettingField';

/** Единица записи журнала: по каталогу, а для профилей заёмщиков — по концу пути. */
function show(path: string, value: string, defs: Map<string, SettingView>): string {
  const def = defs.get(path);
  if (def) return withUnit(def.unit, value);
  if (path.endsWith('.demandLimit')) return `${value} млрд`;
  if (path.endsWith('.maxRate')) return `${value}%`;
  return value;
}

/** Одна строка записи: «<подпись>: <было><единица> → <стало><единица>». */
export function formatChange(i: AppliedChange, defs: Map<string, SettingView>): string {
  return `${i.label}: ${show(i.path, i.from, defs)} → ${show(i.path, i.to, defs)}`;
}

/** Журнал изменений настроек: день игры, автор, что было → что стало. Новые сверху. */
export function SettingsLog({ log, settings }: { log: SettingsLogRow[]; settings: SettingView[] }) {
  const defs = new Map(settings.map((s) => [s.path, s]));
  if (log.length === 0) return <p className="muted">Изменений пока не было. Всё работает по настройкам по умолчанию.</p>;
  return (
    <div className="stack">
      {log.map((entry) => (
        <article key={entry.id} className="card soft" data-testid="log-entry">
          <h3>{`День ${entry.day} · ${entry.author === 'admin' ? 'преподаватель' : entry.author} · ${new Date(entry.createdAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`}</h3>
          <ul className="plain-list">
            {entry.items.map((i) => <li key={i.path}>{formatChange(i, defs)}</li>)}
          </ul>
        </article>
      ))}
    </div>
  );
}
