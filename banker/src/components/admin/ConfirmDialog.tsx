'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';

/**
 * Окно подтверждения необратимого действия (родной <dialog>: фокус остаётся внутри окна, Esc отменяет).
 * «Отмена» стоит первой, чтобы случайное нажатие Enter ничего не делало. Клик по затемнению окно не закрывает.
 */
export function ConfirmDialog({ title, children, confirmLabel, onConfirm, onCancel, busy = false, confirmDisabled = false }: {
  title: string; children?: ReactNode; confirmLabel: string; onConfirm: () => void; onCancel: () => void; busy?: boolean;
  /** Кнопка подтверждения недоступна (например, пока не введено название), «Отмена» при этом работает. */
  confirmDisabled?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => { if (d?.open) d.close(); };
  }, []);
  return (
    <dialog ref={ref} className="dialog" aria-labelledby={titleId} onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }}>
      <div className="stack">
        <h2 id={titleId}>{title}</h2>
        {children}
        <div className="row">
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>Отмена</button>
          <button type="button" className="btn primary" onClick={onConfirm} disabled={busy || confirmDisabled}>{confirmLabel}</button>
        </div>
      </div>
    </dialog>
  );
}
