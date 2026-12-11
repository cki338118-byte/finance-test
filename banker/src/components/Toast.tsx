'use client';

import { useEffect } from 'react';

/** Короткое уведомление внизу экрана; закрывается само. */
export function Toast({ message, kind = 'ok', onClose, ms = 5000 }: { message: string; kind?: 'ok' | 'danger'; onClose: () => void; ms?: number }) {
  useEffect(() => {
    const t = setTimeout(onClose, ms);
    return () => clearTimeout(t);
  }, [message, ms, onClose]);
  return (
    <div className={`toast ${kind}`} role="status">
      <span>{kind === 'ok' ? '✓ ' : '✕ '}{message}</span>
      <button type="button" className="btn link" onClick={onClose}>Закрыть</button>
    </div>
  );
}
