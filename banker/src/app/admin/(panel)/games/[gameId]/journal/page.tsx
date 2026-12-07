'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { BalanceResult, type BalanceReport } from '@/components/admin/BalanceResult';
import { GameNav } from '@/components/admin/GameNav';
import { JournalTable } from '@/components/admin/JournalTable';
import { formatChange } from '@/components/admin/SettingsLog';
import { adminErrorText } from '@/components/admin/errors';
import { Tabs } from '@/components/Tabs';
import { JOURNAL_GROUPS, type AdminEventsResponse, type AdminGameResponse, type JournalGroup, type JournalPage, type JournalRow, type SettingsPage } from '@/lib/admin-types';
import { api } from '@/lib/client/api';
import { useApi } from '@/lib/client/useApi';

const PAGE = 50;
interface Filters { bankId: string; group: JournalGroup; fromDay: string; toDay: string; text: string }
const EMPTY: Filters = { bankId: '', group: 'all', fromDay: '', toDay: '', text: '' };
type Errors = Partial<Record<'fromDay' | 'toDay', string>>;

function checkDays(f: Filters): Errors {
  const e: Errors = {};
  const ok = (s: string) => s.trim() === '' || /^\d{1,4}$/.test(s.trim()) && Number(s) >= 1;
  if (!ok(f.fromDay)) e.fromDay = 'День «с» — целое число от 1 до 9999.';
  if (!ok(f.toDay)) e.toDay = 'День «по» — целое число от 1 до 9999.';
  if (!e.fromDay && !e.toDay && f.fromDay.trim() && f.toDay.trim() && Number(f.fromDay) > Number(f.toDay)) e.toDay = 'День «с» не может быть позже дня «по».';
  return e;
}

function queryOf(f: Filters, before?: number): string {
  const q = new URLSearchParams({ limit: String(PAGE) });
  if (f.bankId) q.set('bankId', f.bankId);
  if (f.group !== 'all') q.set('group', f.group);
  if (f.fromDay.trim()) q.set('fromDay', f.fromDay.trim());
  if (f.toDay.trim()) q.set('toDay', f.toDay.trim());
  if (f.text.trim()) q.set('text', f.text.trim());
  if (before !== undefined) q.set('before', String(before));
  return q.toString();
}

/** Журнал проводок с фильтрами и проверкой баланса; вторая вкладка — общая лента правок настроек и событий. */
export default function AdminJournalPage() {
  const { gameId } = useParams<{ gameId: string }>();
  const game = useApi<AdminGameResponse>(`/api/admin/games/${gameId}`);
  const [tab, setTab] = useState('journal');
  const [form, setForm] = useState<Filters>(EMPTY);
  const [applied, setApplied] = useState<Filters>(EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [rows, setRows] = useState<JournalRow[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [more, setMore] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [balance, setBalance] = useState<BalanceReport | null>(null);
  const [checking, setChecking] = useState(false);
  const request = useRef(0);
  const base = `/api/admin/games/${gameId}`;

  // первая страница при каждом применении фильтров; ответ на устаревший запрос отбрасывается
  useEffect(() => {
    const id = ++request.current;
    setLoaded(false);
    setFailure(null);
    api<JournalPage>(`${base}/journal?${queryOf(applied)}`).then((p) => {
      if (id !== request.current) return;
      setRows(p.rows); setNext(p.nextBefore); setLoaded(true);
    }).catch((e) => {
      if (id !== request.current) return;
      setRows([]); setNext(null); setLoaded(true); setFailure(adminErrorText(e));
    });
  }, [applied, base]);

  const loadMore = useCallback(async () => {
    if (next === null || more) return;
    const id = request.current;
    setMore(true);
    try {
      const p = await api<JournalPage>(`${base}/journal?${queryOf(applied, next)}`);
      if (id !== request.current) return;
      setRows((cur) => { const seen = new Set(cur.map((r) => r.seq)); return [...cur, ...p.rows.filter((r) => !seen.has(r.seq))]; });
      setNext(p.nextBefore);
    } catch (e) {
      setFailure(adminErrorText(e));
    } finally {
      setMore(false);
    }
  }, [applied, base, more, next]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const found = checkDays(form);
    setErrors(found);
    if (Object.keys(found).length === 0) { setLoaded(false); setApplied({ ...form }); } // прежние строки скрываются сразу, а не после ответа сервера
  }
  function reset() { setForm(EMPTY); setErrors({}); setLoaded(false); setApplied(EMPTY); }

  async function checkBalance() {
    if (checking) return;
    setChecking(true);
    setFailure(null);
    try { setBalance(await api<BalanceReport>(`${base}/verify-balance`, { method: 'POST' })); } catch (e) { setFailure(adminErrorText(e)); } finally { setChecking(false); }
  }

  const set = (name: keyof Filters, value: string) => { setForm((f) => ({ ...f, [name]: value })); setErrors((er) => { const { [name as 'fromDay']: _gone, ...rest } = er; return rest; }); };

  if (!game.data) {
    return (
      <div className="stack">
        <p><Link href="/admin">← Все игры</Link></p>
        {game.error
          ? <div className="alert danger" role="alert">{game.error.status === 404 ? 'Игра не найдена. Возможно, её удалили или адрес набран неверно.' : game.error.message}</div>
          : <p className="muted" role="status">Загружаем игру…</p>}
      </div>
    );
  }

  return (
    <div className="stack">
      <p className="no-print"><Link href={`/admin/games/${gameId}`}>← К панели игры</Link></p>
      <h1>{`Журнал игры «${game.data.game.name}»`}</h1>
      <GameNav gameId={gameId} current="journal" />

      <section className="card stack" aria-labelledby="balance-title">
        <h2 id="balance-title">Проверка баланса</h2>
        <p className="muted">Сайт сверяет у каждого банка активы, обязательства и капитал, а также записи по сделкам с проводками.</p>
        <div><button type="button" className="btn primary" disabled={checking} onClick={checkBalance}>Проверить баланс всех банков</button></div>
        {balance && <BalanceResult report={balance} />}
      </section>

      <Tabs tabs={[{ key: 'journal', label: 'Журнал' }, { key: 'feed', label: 'Изменения настроек и события' }]} active={tab} onChange={setTab} label="Разделы журнала" />
      <div role="tabpanel" aria-labelledby={`tab-${tab}`} className="stack">
        {tab === 'journal' && (
          <>
            <form className="card stack" onSubmit={submit} noValidate aria-label="Фильтры журнала">
              <div className="grid cols-4">
                <div className="field">
                  <label htmlFor="bankId">Банк</label>
                  <select id="bankId" name="bankId" value={form.bankId} onChange={(e) => set('bankId', e.target.value)}>
                    <option value="">Все банки</option>
                    {game.data.banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="group">Что показать</label>
                  <select id="group" name="group" value={form.group} onChange={(e) => set('group', e.target.value)}>
                    {JOURNAL_GROUPS.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="fromDay">С дня</label>
                  <input id="fromDay" name="fromDay" type="text" inputMode="numeric" value={form.fromDay} onChange={(e) => set('fromDay', e.target.value)}
                    aria-invalid={errors.fromDay ? true : undefined} aria-describedby={errors.fromDay ? 'fromDay-error' : undefined} />
                  {errors.fromDay && <div className="error" id="fromDay-error">{errors.fromDay}</div>}
                </div>
                <div className="field">
                  <label htmlFor="toDay">По день</label>
                  <input id="toDay" name="toDay" type="text" inputMode="numeric" value={form.toDay} onChange={(e) => set('toDay', e.target.value)}
                    aria-invalid={errors.toDay ? true : undefined} aria-describedby={errors.toDay ? 'toDay-error' : undefined} />
                  {errors.toDay && <div className="error" id="toDay-error">{errors.toDay}</div>}
                </div>
              </div>
              <div className="field">
                <label htmlFor="text">Поиск по описанию</label>
                <input id="text" name="text" type="text" maxLength={60} value={form.text} onChange={(e) => set('text', e.target.value)} />
              </div>
              <div className="row">
                <button type="submit" className="btn primary">Показать</button>
                <button type="button" className="btn" onClick={reset}>Сбросить</button>
              </div>
            </form>

            {failure && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{failure}</div>}
            {!loaded && <p className="muted" role="status">Загружаем записи…</p>}
            {loaded && rows.length === 0 && !failure && <p className="card soft" data-testid="journal-empty">Записей нет. Измените фильтры или дождитесь операций команд.</p>}
            {loaded && rows.length > 0 && <JournalTable rows={rows} />}
            {loaded && next !== null && <div><button type="button" className="btn" disabled={more} onClick={loadMore}>Показать ещё</button></div>}
          </>
        )}
        {tab === 'feed' && <Feed gameId={gameId} />}
      </div>
    </div>
  );
}

interface FeedItem { key: string; at: string; day: number; kind: 'settings' | 'event'; title: string; lines: string[]; auto: boolean }

/** Общая лента: правки настроек и проведённые события вместе, новые сверху. */
function Feed({ gameId }: { gameId: string }) {
  const settings = useApi<SettingsPage>(`/api/admin/games/${gameId}/settings`);
  const events = useApi<AdminEventsResponse>(`/api/admin/games/${gameId}/events`);
  const items = useMemo<FeedItem[]>(() => {
    if (!settings.data || !events.data) return [];
    const defs = new Map(settings.data.settings.map((s) => [s.path, s]));
    const out: FeedItem[] = [
      ...settings.data.log.map((l) => ({ key: `s${l.id}`, at: l.createdAt, day: l.day, kind: 'settings' as const, title: 'Изменение настроек', lines: l.items.map((i) => formatChange(i, defs)), auto: false })),
      ...events.data.events.map((e) => ({ key: `e${e.id}`, at: e.createdAt, day: e.day, kind: 'event' as const, title: e.title, lines: [e.description], auto: e.auto })),
    ];
    return out.sort((a, b) => b.at.localeCompare(a.at));
  }, [settings.data, events.data]);

  if (settings.error || events.error) return <div className="alert danger" role="alert">{(settings.error ?? events.error)!.message}</div>;
  if (!settings.data || !events.data) return <p className="muted" role="status">Загружаем ленту…</p>;
  if (items.length === 0) return <p className="card soft">Пока ничего не менялось и событий не было.</p>;
  return (
    <div className="stack">
      {items.map((i) => (
        <article key={i.key} className="card soft" data-testid="feed-row">
          <h3>
            {`День ${i.day} · ${i.title} `}
            <span className={`badge ${i.kind === 'settings' ? 'yellow' : 'neutral'}`}>{i.kind === 'settings' ? 'Настройки' : 'Событие'}</span>
            {i.auto && <> <span className="badge neutral">автоматически</span></>}
          </h3>
          <ul className="plain-list">{i.lines.map((l, n) => <li key={n}>{l}</li>)}</ul>
        </article>
      ))}
    </div>
  );
}
