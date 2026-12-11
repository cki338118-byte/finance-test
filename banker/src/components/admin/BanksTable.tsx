'use client';

import Decimal from 'decimal.js';
import { useMemo, useRef, useState } from 'react';
import type { AdminBankRow, TrafficLevel } from '@/lib/admin-types';
import { ApiFailure, api } from '@/lib/client/api';
import { formatSum } from '@/lib/format';
import { StatusBadge } from '../StatusBadge';
import { ConfirmDialog } from './ConfirmDialog';
import { adminErrorText } from './errors';
import type { PasswordRow } from './PasswordsCard';

type SortKey = 'name' | 'traffic' | 'capital' | 'monthProfit' | 'totalProfit' | 'deposits' | 'loans' | 'freeCash' | 'violations' | 'fines';

const COLUMNS: { key: SortKey; label: string; num: boolean }[] = [
  { key: 'name', label: 'Банк', num: false }, { key: 'traffic', label: 'Состояние', num: false },
  { key: 'capital', label: 'Капитал', num: true }, { key: 'monthProfit', label: 'Прибыль за месяц', num: true },
  { key: 'totalProfit', label: 'Прибыль всего', num: true }, { key: 'deposits', label: 'Вклады', num: true },
  { key: 'loans', label: 'Кредиты', num: true }, { key: 'freeCash', label: 'Свободные деньги', num: true },
  { key: 'violations', label: 'Нарушения', num: true }, { key: 'fines', label: 'Штрафы', num: true },
];

const SEVERITY: Record<TrafficLevel, number> = { green: 0, yellow: 1, red: 2 };

function compare(a: AdminBankRow, b: AdminBankRow, key: SortKey): number {
  switch (key) {
    case 'name': return a.name.localeCompare(b.name, 'ru');
    case 'traffic': return SEVERITY[a.traffic] - SEVERITY[b.traffic];
    case 'violations': return a.violations - b.violations;
    default: return new Decimal(a[key]).comparedTo(b[key]);
  }
}

/** Рейтинг банков по итоговой прибыли; банки без лицензии — внизу и вне зачёта. */
export function rankBanks(banks: AdminBankRow[]): { rank: number | null; bank: AdminBankRow }[] {
  const byProfit = (a: AdminBankRow, b: AdminBankRow) => new Decimal(b.totalProfit).comparedTo(a.totalProfit) || a.name.localeCompare(b.name, 'ru');
  const active = banks.filter((b) => b.status === 'active').sort(byProfit);
  const out = banks.filter((b) => b.status !== 'active').sort(byProfit);
  return [...active.map((bank, i) => ({ rank: i + 1, bank })), ...out.map((bank) => ({ rank: null, bank }))];
}

/**
 * Таблица банков игры: те же цифры, что видят команды. Сортировка по клику на заголовок, светофор значком и словом,
 * «Зайти в банк» (только чтение) и «Сменить пароль» (новый пароль показывается один раз).
 */
export function BanksTable({ gameId, banks, onPasswords, onChanged }: {
  gameId: string; banks: AdminBankRow[]; onPasswords: (title: string, rows: PasswordRow[]) => void; onChanged: () => void;
}) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' } | null>(null);
  const [reset, setReset] = useState<AdminBankRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inflight = useRef(false);

  const rows = useMemo(() => {
    if (!sort) return banks;
    const sign = sort.dir === 'asc' ? 1 : -1;
    return [...banks].sort((a, b) => sign * compare(a, b, sort.key) || a.name.localeCompare(b.name, 'ru'));
  }, [banks, sort]);

  const click = (key: SortKey) => setSort((s) => (s && s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));

  async function enter(bank: AdminBankRow) {
    if (inflight.current) return;
    inflight.current = true;
    setError(null);
    try {
      const r = await api<{ redirect: string }>(`/api/admin/games/${gameId}/banks/${bank.id}/view`, { method: 'POST' });
      window.location.assign(r.redirect);
    } catch (e) {
      setError(adminErrorText(e));
      inflight.current = false;
    }
  }

  async function doReset(bank: AdminBankRow) {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ password: string }>(`/api/admin/banks/${bank.id}/password`, { method: 'POST' });
      onPasswords(`Новый пароль команды «${bank.name}»`, [{ name: bank.name, password: r.password }]);
    } catch (e) {
      setError(e instanceof ApiFailure ? e.message : adminErrorText(e));
    } finally {
      inflight.current = false;
      setBusy(false);
      setReset(null);
      onChanged();
    }
  }

  return (
    <section className="card stack" aria-labelledby="banks-title">
      <h2 id="banks-title">Банки</h2>
      {error && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{error}</div>}
      {banks.length === 0 && <p className="muted">В игре пока нет команд.</p>}
      {banks.length > 0 && (
        <div className="table-wrap" data-testid="banks-scroll">
          <table className="table banks-table" data-testid="banks-table">
            <caption className="sr-only">Банки игры: состояние, деньги и нарушения</caption>
            <thead>
              <tr>
                {COLUMNS.map((c) => {
                  const active = sort?.key === c.key;
                  return (
                    <th key={c.key} scope="col" className={`${c.key === 'name' ? 'bank-cell' : ''}${c.num ? ' num' : ''}`.trim() || undefined} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                      <button type="button" className="sort" onClick={() => click(c.key)}>
                        {c.label}<span aria-hidden="true">{active ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}</span>
                      </button>
                    </th>
                  );
                })}
                <th scope="col">Ближайший разрыв</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((b) => (
                <tr key={b.id} data-testid="bank-row" data-bank-id={b.id}>
                  <th scope="row" data-col="name" className="bank-cell">
                    <div className="bank-name">{b.name}</div>
                    {b.bot && <span className="badge neutral" data-testid="bot-badge">Бот</span>}
                    {b.status === 'revoked' && <span className="badge red">Лицензия отозвана</span>}
                    <div className="bank-actions">
                      <button type="button" className="btn" aria-label={`Зайти в банк «${b.name}»`} onClick={() => enter(b)}>Зайти в банк</button>
                      {!b.bot && <button type="button" className="btn" aria-label={`Сменить пароль команды «${b.name}»`} onClick={() => setReset(b)}>Сменить пароль</button>}
                    </div>
                  </th>
                  <td><StatusBadge status={b.traffic} word={b.status === 'revoked' ? 'лицензия отозвана' : undefined} /></td>
                  <td className="num">{formatSum(new Decimal(b.capital))}</td>
                  <td className="num">{formatSum(new Decimal(b.monthProfit))}</td>
                  <td className="num">{formatSum(new Decimal(b.totalProfit))}</td>
                  <td className="num">{formatSum(new Decimal(b.deposits))}</td>
                  <td className="num">{formatSum(new Decimal(b.loans))}</td>
                  <td className="num">{formatSum(new Decimal(b.freeCash))}</td>
                  <td className="num norms-cell">
                    {b.violations}
                    {b.violations > 0 && <div className="small muted">{b.norms.filter((n) => !n.ok).map((n) => n.label).join(', ')}</div>}
                  </td>
                  <td className="num">{formatSum(new Decimal(b.fines))}</td>
                  <td className="gap-cell">{b.nextGap ? `Не хватит денег ${b.nextGap.dayLabel}: ${formatSum(new Decimal(b.nextGap.shortfall))}` : 'нет'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {reset && (
        <ConfirmDialog title={`Сменить пароль команды «${reset.name}»?`} confirmLabel="Сменить пароль" busy={busy} onCancel={() => setReset(null)} onConfirm={() => doReset(reset)}>
          <p>Старый пароль перестанет работать, а игрок будет выведен из системы. Новый пароль показывается один раз.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
