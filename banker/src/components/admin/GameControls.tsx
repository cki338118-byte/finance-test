'use client';

import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { AdminGameRow } from '@/lib/admin-types';
import { api } from '@/lib/client/api';
import { plural } from '@/lib/format';
import { ConfirmDialog } from './ConfirmDialog';
import { adminErrorText } from './errors';

interface Confirm { title: string; text: ReactNode; label: string; run: () => Promise<void> }
interface BalanceReport { ok: boolean; banks: { bankId: string; name: string; diff: string; subledgerDiffs: unknown[] }[] }

const daysWord = (n: number) => `${n} ${plural(n, 'день', 'дня', 'дней')}`;

/**
 * Управление ходом игры: начать, закрыть день, перейти к дню, пауза, проверка баланса, закрыть раунд.
 * Необратимые действия спрашивают подтверждение; повторное нажатие, пока действие идёт, игнорируется,
 * а сервер к тому же сверяет номер закрываемого дня — второй день случайно не закроется.
 */
export function GameControls({ game, onChanged }: { game: AdminGameRow; onChanged: () => void }) {
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ closed: number; total: number; failed: boolean; target: number } | null>(null);
  const [target, setTarget] = useState('');
  const [targetError, setTargetError] = useState<string | null>(null);
  const [balance, setBalance] = useState<BalanceReport | null>(null);
  const inflight = useRef(false);

  const base = `/api/admin/games/${game.id}`;
  const allClosed = game.day > game.totalDays;
  const playing = game.status === 'running' || game.status === 'paused';

  /** Выполняет действие один раз: пока оно идёт, повторные нажатия игнорируются; ошибка показывается словами. */
  async function once(action: () => Promise<void>) {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(adminErrorText(e));
    } finally {
      inflight.current = false;
      setBusy(false);
      setConfirm(null);
      onChanged();
    }
  }
  const post = <T,>(path: string, body?: unknown) => api<T>(`${base}/${path}`, { method: 'POST', body });

  const start = () => setConfirm({
    title: 'Начать игру?', label: 'Начать игру',
    text: <p>Команды смогут работать с первого дня. Состав команд после начала изменить будет нельзя.</p>,
    run: async () => { await post('start'); },
  });

  const nextDay = () => {
    const day = game.day;
    setConfirm({
      title: `Закрыть день ${day}?`, label: `Закрыть день ${day}`,
      text: <p>Это нельзя отменить: проценты, платежи и штрафы будут начислены сразу всем командам.</p>,
      run: async () => { await post('close-day', { expectedDay: day }); },
    });
  };

  const goTo = (e: FormEvent) => {
    e.preventDefault();
    setTargetError(null);
    const text = target.trim();
    const n = /^\d{1,4}$/.test(text) ? Number(text) : NaN;
    if (!Number.isInteger(n)) return setTargetError(`День — целое число от ${game.day + 1} до ${game.totalDays + 1}.`);
    if (n <= game.day) return setTargetError(`Укажите день позже текущего: сейчас день ${game.day}.`);
    if (n > game.totalDays + 1) return setTargetError(`Игра длится ${game.totalDays} ${plural(game.totalDays, 'день', 'дня', 'дней')}: можно перейти максимум к дню ${game.totalDays + 1}.`);
    const from = game.day;
    const last = n - 1;
    setConfirm({
      title: from === last ? `Закрыть день ${from}?` : `Закрыть дни с ${from} по ${last}?`, label: 'Перейти',
      text: <p>{`Будет закрыто: ${daysWord(last - from + 1)}. Это нельзя отменить: проценты, платежи и штрафы начислятся за каждый день.`}</p>,
      run: () => advance(n, last - from + 1),
    });
  };

  /** Закрывает дни порциями (до трёх за запрос); состояние берётся из базы, поэтому прерванный переход можно продолжить. */
  async function advance(to: number, total: number) {
    let closed = progress && progress.failed && progress.target === to ? progress.closed : 0;
    setProgress({ closed, total, failed: false, target: to });
    try {
      for (let guard = 0; guard < 200; guard++) {
        const r = await post<{ closedDays: number[]; done: boolean }>('advance', { targetDay: to });
        closed += r.closedDays.length;
        setProgress({ closed, total, failed: false, target: to });
        if (r.done || r.closedDays.length === 0) break;
      }
      setTarget('');
    } catch (e) {
      setProgress({ closed, total, failed: true, target: to });
      throw e;
    }
  }

  const togglePause = () => once(async () => { await post(game.status === 'paused' ? 'resume' : 'pause'); });
  const verify = () => once(async () => { setBalance(await post<BalanceReport>('verify-balance')); });
  const closeRound = () => setConfirm({
    title: 'Закрыть раунд?', label: 'Закрыть раунд',
    text: <p>Игра завершится, а итоговый рейтинг станет окончательным. Это нельзя отменить.</p>,
    run: async () => { await post('close-round'); },
  });

  return (
    <section className="card stack" aria-labelledby="flow-title">
      <h2 id="flow-title">Ход игры</h2>
      {game.status === 'draft' && <p className="muted">Игра ещё не началась. Добавьте команды и нажмите «Начать игру».</p>}
      {game.status === 'finished' && <p className="alert info">Игра завершена. Итоговый рейтинг — ниже.</p>}
      {playing && allClosed && <p className="alert info">{`Все ${daysWord(game.totalDays)} игры пройдены. Проверьте баланс и закройте раунд.`}</p>}
      {error && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{error}</div>}

      <div className="row">
        {game.status === 'draft' && <button type="button" className="btn primary" disabled={busy || game.teams === 0} onClick={start}>Начать игру</button>}
        {playing && !allClosed && <button type="button" className="btn primary" disabled={busy} onClick={nextDay}>Следующий день</button>}
        {game.status === 'running' && !allClosed && <button type="button" className="btn" disabled={busy} onClick={togglePause}>Пауза</button>}
        {game.status === 'paused' && !allClosed && <button type="button" className="btn" disabled={busy} onClick={togglePause}>Продолжить</button>}
        {playing && allClosed && <button type="button" className="btn primary" disabled={busy} onClick={closeRound}>Закрыть раунд</button>}
        {game.status !== 'draft' && <button type="button" className="btn" disabled={busy} onClick={verify}>Проверить баланс</button>}
      </div>
      {game.status === 'draft' && game.teams === 0 && <p className="muted small">Чтобы начать игру, добавьте хотя бы одну команду.</p>}

      {playing && !allClosed && (
        <form className="field" onSubmit={goTo} noValidate>
          <label htmlFor="targetDay">Перейти к дню</label>
          <div className="row nowrap">
            <input id="targetDay" name="targetDay" type="text" inputMode="numeric" value={target} onChange={(e) => setTarget(e.target.value)}
              aria-invalid={targetError ? true : undefined} aria-describedby={targetError ? 'targetDay-error' : 'targetDay-hint'} />
            <button type="submit" className="btn" disabled={busy}>Перейти</button>
          </div>
          {targetError ? <div className="error" id="targetDay-error">{targetError}</div>
            : <div className="hint" id="targetDay-hint">{`Все дни до указанного будут закрыты по очереди. Сейчас день ${game.day} из ${game.totalDays}.`}</div>}
        </form>
      )}

      {progress && (
        <div className={`alert ${progress.failed ? 'warn' : 'info'}`} data-testid="progress" role="status">
          {`Закрыто дней: ${progress.closed} из ${progress.total}`}
          {progress.failed && (
            <>
              {'. Переход прервался. '}
              <button type="button" className="btn link" disabled={busy}
                onClick={() => once(() => advance(progress.target, progress.total))}>Продолжить переход</button>
            </>
          )}
        </div>
      )}

      {balance && (
        <div className={`alert ${balance.ok ? 'ok' : 'danger'}`} data-testid="balance-result" role="status">
          {balance.ok
            ? 'Всё сходится: у каждого банка активы равны обязательствам плюс капитал.'
            : balance.banks.filter((b) => b.diff !== '0' && b.diff !== '0.00' || b.subledgerDiffs.length > 0).map((b) => (
              <p key={b.bankId}>{`У банка «${b.name}» не сходится на ${b.diff} сумов.`}</p>
            ))}
        </div>
      )}

      {confirm && (
        <ConfirmDialog title={confirm.title} confirmLabel={confirm.label} busy={busy} onCancel={() => setConfirm(null)} onConfirm={() => once(confirm.run)}>
          {confirm.text}
        </ConfirmDialog>
      )}
    </section>
  );
}
