'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BorrowersEditor } from '@/components/admin/BorrowersEditor';
import { GameNav } from '@/components/admin/GameNav';
import { SettingField } from '@/components/admin/SettingField';
import { SettingsLog } from '@/components/admin/SettingsLog';
import { adminErrorText } from '@/components/admin/errors';
import { Tabs } from '@/components/Tabs';
import type { AdminGameResponse, AppliedChange, SettingsPage } from '@/lib/admin-types';
import { ApiFailure, api } from '@/lib/client/api';
import { useApi } from '@/lib/client/useApi';
import { plural } from '@/lib/format';

const norm = (s: string) => s.trim().replace(',', '.');
type Result = { kind: 'ok' | 'error'; text: string } | null;

/**
 * Настройки игры: параметры по разделам, профили заёмщиков и журнал изменений. Введённое хранится на странице,
 * пока его не сохранят; сохраняются только изменённые поля, пакетом «всё или ничего»; ошибки стоят под полями.
 */
export default function AdminSettingsPage() {
  const { gameId } = useParams<{ gameId: string }>();
  const settingsPath = `/api/admin/games/${gameId}/settings`;
  const settings = useApi<SettingsPage>(settingsPath);
  const [fresh, setFresh] = useState<SettingsPage | null>(null);
  const game = useApi<AdminGameResponse>(`/api/admin/games/${gameId}`);
  const [tab, setTab] = useState('sec-0');
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<Result>(null);
  const [busy, setBusy] = useState(false);

  const data = fresh ?? settings.data;
  /** Перечитывает настройки и дожидается ответа: результат сохранения показывается уже при новых значениях. */
  const refresh = useCallback(async () => { try { setFresh(await api<SettingsPage>(settingsPath)); } catch { /* прежние данные остаются на экране */ } }, [settingsPath]);
  // введённое, которое совпало с сохранённым значением, больше не нужно хранить отдельно
  useEffect(() => {
    if (!data) return;
    setDraft((d) => {
      const keep = Object.fromEntries(Object.entries(d).filter(([p, v]) => { const s = data.settings.find((x) => x.path === p); return s && norm(v) !== norm(s.value); }));
      return Object.keys(keep).length === Object.keys(d).length ? d : keep;
    });
  }, [data]);
  const sections = useMemo(() => [...new Set((data?.settings ?? []).map((s) => s.section))], [data]);
  const tabs = useMemo(() => [
    ...sections.map((name, i) => ({ key: `sec-${i}`, label: name })),
    { key: 'borrowers', label: 'Заёмщики' },
    { key: 'log', label: 'Журнал изменений' },
  ], [sections]);

  if (!data) {
    const notFound = settings.error?.status === 404;
    return (
      <div className="stack">
        <p><Link href="/admin">← Все игры</Link></p>
        {settings.error
          ? <div className="alert danger" role="alert">{notFound ? 'Игра не найдена. Возможно, её удалили или адрес набран неверно.' : settings.error.message}</div>
          : <p className="muted" role="status">Загружаем настройки…</p>}
      </div>
    );
  }

  const finished = game.data?.game.status === 'finished';
  const valueOf = (path: string, saved: string) => draft[path] ?? saved;
  const pending = data.settings.filter((s) => draft[s.path] !== undefined && norm(draft[s.path]) !== norm(s.value));
  const sectionOf = new Map(data.settings.map((s) => [s.path, s.section]));

  /** Отправляет пакет изменений: ошибки раскладываются по полям, при успехе введённое очищается. */
  async function submit(changes: Record<string, string>) {
    if (busy) return;
    setBusy(true);
    setResult(null);
    try {
      const r = await api<{ applied: AppliedChange[] }>(`/api/admin/games/${gameId}/settings`, { method: 'PATCH', body: { changes } });
      setDraft((d) => ({ ...d, ...changes })); // до перечитывания поле показывает уже сохранённое значение
      setErrors({});
      await refresh();
      const n = r.applied.length;
      setResult(n === 0
        ? { kind: 'ok', text: 'Значения не изменились: сохранять нечего.' }
        : { kind: 'ok', text: `Сохранено: ${n} ${plural(n, 'изменение', 'изменения', 'изменений')}. Новые значения действуют на новые операции; уже открытые сделки не меняются.` });
    } catch (e) {
      const list = e instanceof ApiFailure ? (e.body as { errors?: { path: string; message: string }[] } | undefined)?.errors : undefined;
      if (Array.isArray(list) && list.length) {
        setErrors(Object.fromEntries(list.map((x) => [x.path, x.message])));
        const first = sectionOf.get(list[0].path);
        const idx = first ? sections.indexOf(first) : -1;
        if (idx >= 0) setTab(`sec-${idx}`);
        setResult({ kind: 'error', text: `Не удалось сохранить: исправьте отмеченные поля (${list.length}). Ничего не изменено.` });
      } else {
        setResult({ kind: 'error', text: adminErrorText(e) });
      }
    } finally {
      setBusy(false);
    }
  }

  const edit = (path: string, v: string) => {
    setDraft((d) => ({ ...d, [path]: v }));
    setErrors((er) => { if (!(path in er)) return er; const { [path]: _gone, ...rest } = er; return rest; });
    setResult(null);
  };
  const saveAll = () => submit(Object.fromEntries(pending.map((s) => [s.path, draft[s.path].trim()])));
  const cancelAll = () => { setDraft({}); setErrors({}); setResult(null); };

  const activeIdx = tab.startsWith('sec-') ? Number(tab.slice(4)) : -1;
  return (
    <div className="stack">
      <p className="no-print"><Link href={`/admin/games/${gameId}`}>← К панели игры</Link></p>
      <h1>{game.data ? `Настройки игры «${game.data.game.name}»` : 'Настройки игры'}</h1>
      <GameNav gameId={gameId} current="settings" />
      {finished && <div className="alert info" role="note">Игра завершена: настройки менять нельзя.</div>}

      <div className="card stack">
        <div className="row between">
          <span data-testid="pending-count" className="muted">{pending.length ? `Несохранённых изменений: ${pending.length}` : 'Несохранённых изменений нет.'}</span>
          <span className="row">
            <button type="button" className="btn" onClick={cancelAll} disabled={busy || (pending.length === 0 && Object.keys(draft).length === 0)}>Отменить правки</button>
            <button type="button" className="btn primary" onClick={saveAll} disabled={busy || finished || pending.length === 0}>Сохранить изменения</button>
          </span>
        </div>
        {result && (
          <div className={`alert ${result.kind === 'ok' ? 'ok' : 'danger'}`} data-testid="save-result" data-kind={result.kind} role={result.kind === 'ok' ? 'status' : 'alert'}>
            <span aria-hidden="true">{result.kind === 'ok' ? '✓ ' : '✕ '}</span>{result.text}
          </div>
        )}
      </div>

      <Tabs tabs={tabs} active={tab} onChange={setTab} label="Разделы настроек" />
      <div role="tabpanel" aria-labelledby={`tab-${tab}`} className="stack">
        {activeIdx >= 0 && (
          <div className="grid cols-2">
            {data.settings.filter((s) => s.section === sections[activeIdx]).map((s) => (
              <SettingField key={s.path} s={s} value={valueOf(s.path, s.value)} pending={pending.some((p) => p.path === s.path)} error={errors[s.path]}
                disabled={finished || busy} onChange={(v) => edit(s.path, v)} onReset={() => submit({ [s.path]: s.defaultValue })} />
            ))}
          </div>
        )}
        {tab === 'borrowers' && <BorrowersEditor gameId={gameId} borrowers={data.borrowers} disabled={finished} onSaved={refresh} />}
        {tab === 'log' && <SettingsLog log={data.log} settings={data.settings} />}
      </div>
    </div>
  );
}
