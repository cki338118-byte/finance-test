import type { AlertView } from '@/lib/api-types';

const ICON = { danger: '✕', warn: '⚠', info: 'ℹ' } as const;

/** Предупреждения: цвет, значок и текст. Опасные идут первыми. */
export function Warnings({ items }: { items: AlertView[] }) {
  if (!items.length) return null;
  const order = { danger: 0, warn: 1, info: 2 } as const;
  const sorted = [...items].sort((a, b) => order[a.severity] - order[b.severity]);
  return (
    <div className="stack" data-testid="warnings">
      {sorted.map((a, i) => (
        <div key={`${a.code}-${i}`} className={`alert ${a.severity}`}>
          <span aria-hidden="true">{ICON[a.severity]} </span>
          {a.message}
        </div>
      ))}
    </div>
  );
}
