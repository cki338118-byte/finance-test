import type { Level } from '@/lib/api-types';

export const STATUS_WORD: Record<Level, string> = { green: 'всё хорошо', yellow: 'есть риск', red: 'нужно решение' };
export const STATUS_ICON: Record<Level, string> = { green: '✓', yellow: '⚠', red: '✕' };

/** Состояние всегда передаётся тремя способами: цвет, значок и слово — чтобы его понял и человек, не различающий цвета. */
export function StatusBadge({ status, word }: { status: Level; word?: string }) {
  return (
    <span className={`badge ${status}`} data-status={status}>
      <span aria-hidden="true">{STATUS_ICON[status]} </span>
      {word ?? STATUS_WORD[status]}
    </span>
  );
}
