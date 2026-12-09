'use client';

import { useRouter } from 'next/navigation';
import { useId, useRef, useState } from 'react';
import { api } from '@/lib/client/api';
import { ConfirmDialog } from './ConfirmDialog';
import { adminErrorText } from './errors';

const same = (a: string, b: string) => a.trim().toLocaleLowerCase('ru') === b.trim().toLocaleLowerCase('ru');

/**
 * «Удалить игру»: необратимо удаляет игру со всеми банками, операциями и паролями команд.
 * Чтобы не удалить по ошибке, преподаватель вводит название игры ещё раз (сервер сверяет его сам).
 */
export function DeleteGameCard({ gameId, name }: { gameId: string; name: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inflight = useRef(false);
  const inputId = useId();

  const close = () => { setOpen(false); setTyped(''); setError(null); };
  async function remove() {
    if (inflight.current || !same(typed, name)) return;
    inflight.current = true;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/admin/games/${gameId}`, { method: 'DELETE', body: { confirmName: typed } });
      router.replace('/admin');
    } catch (e) {
      setError(adminErrorText(e));
      inflight.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="card stack no-print" data-testid="delete-game">
      <h2>Удалить игру</h2>
      <p className="muted">Игра исчезнет вместе со всеми банками, операциями и паролями команд. Команды больше не смогут войти. Отменить удаление нельзя.</p>
      <div><button type="button" className="btn" onClick={() => setOpen(true)}>Удалить игру…</button></div>
      {open && (
        <ConfirmDialog title={`Удалить игру «${name}»?`} confirmLabel="Удалить навсегда" busy={busy} confirmDisabled={!same(typed, name)} onCancel={close} onConfirm={() => void remove()}>
          <p>Это действие нельзя отменить. Чтобы подтвердить, введите название игры: <strong>{name}</strong></p>
          <div className="field">
            <label htmlFor={inputId}>Название игры</label>
            <input id={inputId} type="text" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} disabled={busy} />
          </div>
          {error && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{error}</div>}
        </ConfirmDialog>
      )}
    </section>
  );
}
