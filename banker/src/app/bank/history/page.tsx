'use client';

import Decimal from 'decimal.js';
import { useMemo, useState } from 'react';
import type { HistoryResponse, NewsView } from '@/lib/api-types';
import { dayLabel, formatSum } from '@/lib/format';
import { useApi } from '@/lib/client/useApi';

const MINE = new Set(['raise', 'loan', 'bond', 'capital']);

interface FeedItem { type: 'operation' | 'news'; key: string; day: number; text: string; mine: boolean }

/** «История»: операции банка и новости вместе, новое сверху. */
export default function HistoryPage() {
  const history = useApi<HistoryResponse>('/api/bank/history?limit=100', { pollMs: 8000 });
  const news = useApi<{ items: NewsView[] }>('/api/bank/news', { pollMs: 8000 });
  const [onlyMine, setOnlyMine] = useState(false);

  const feed = useMemo<FeedItem[]>(() => {
    const ops: FeedItem[] = (history.data?.items ?? []).map((i, n) => ({
      type: 'operation', key: `op-${n}`, day: i.day, mine: MINE.has(i.kind),
      text: `${i.dayLabel} · ${i.title}${i.cash ? ` · ${new Decimal(i.cash).gt(0) ? '+' : ''}${formatSum(new Decimal(i.cash))}` : ''}`,
    }));
    const msgs: FeedItem[] = (news.data?.items ?? []).map((n) => ({
      type: 'news', key: `news-${n.id}`, day: n.day, mine: false, text: `${dayLabel(n.day)} · ${n.text}`,
    }));
    return [...ops, ...msgs].sort((a, b) => b.day - a.day);
  }, [history.data, news.data]);

  const shown = onlyMine ? feed.filter((i) => i.type === 'operation' && i.mine) : feed;
  const loading = history.loading || news.loading;
  const failed = !history.data && !news.data ? (history.error ?? news.error) : null;

  return (
    <div className="stack">
      <h1>История</h1>
      <p className="muted">Что делал ваш банк и что с ним происходило. Новое — сверху.</p>
      <label className="choice"><input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} /><span>Только мои операции</span></label>
      {loading && <p className="muted" role="status">Загружаем данные…</p>}
      {failed && (
        <div className="card stack">
          <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{failed.message}</div>
          <div><button type="button" className="btn primary" onClick={() => { history.reload(); news.reload(); }}>Повторить</button></div>
        </div>
      )}
      {!loading && !failed && shown.length === 0 && <p className="muted">Пока ничего не происходило.</p>}
      <ul className="plain-list">
        {shown.map((i) => (
          <li key={i.key} data-feed={i.type} data-day={i.day}>
            <span aria-hidden="true">{i.type === 'news' ? '📰 ' : '• '}</span>{i.text}
          </li>
        ))}
      </ul>
    </div>
  );
}
