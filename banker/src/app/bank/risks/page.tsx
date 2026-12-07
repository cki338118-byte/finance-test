'use client';

import Link from 'next/link';
import Decimal from 'decimal.js';
import type { Level, RiskView, RisksResponse } from '@/lib/api-types';
import { formatPercent, formatSum } from '@/lib/format';
import { useApi } from '@/lib/client/useApi';
import { HelpButton } from '@/components/HelpButton';
import { StatusBadge } from '@/components/StatusBadge';

const LEVEL: Record<RiskView['level'], Level> = { low: 'green', medium: 'yellow', high: 'red' };

function RiskCard({ r }: { r: RiskView }) {
  return (
    <article className={`card stack risk ${r.level}`} data-risk={r.key}>
      <div className="row between">
        <h2>{r.title}</h2>
        <span data-risk-level={r.level}><StatusBadge status={LEVEL[r.level]} word={`${r.levelWord} риск`} /></span>
      </div>
      <p>
        <strong>{`Возможный ущерб: ${formatSum(new Decimal(r.damage))}`}</strong>
        {r.damagePct ? ` — это ${formatPercent(new Decimal(r.damagePct), 0)} капитала.` : '.'}
      </p>
      <p>{r.cause}</p>
      <div>
        <div className="muted small">Что можно сделать:</div>
        <div className="row solutions">
          {r.solutions.map((s) => (s.href
            ? <Link key={s.label} href={s.href} className="btn" data-solution>{s.label}</Link>
            : <span key={s.label} className="muted" data-solution>{s.label}</span>))}
        </div>
      </div>
      <HelpButton term={r.key} />
    </article>
  );
}

/** «Риски»: пять рисков банка — уровень, возможный ущерб, причина и способы решения. */
export default function RisksPage() {
  const { data, error, loading, reload } = useApi<RisksResponse>('/api/bank/risks', { pollMs: 5000 });
  return (
    <div className="stack">
      <h1>Риски</h1>
      <p className="muted">Пять вещей, которые могут навредить банку. Для каждой — насколько это опасно, сколько можно потерять и что с этим делать.</p>
      {loading && <p className="muted" role="status">Загружаем данные…</p>}
      {!data && !loading && (
        <div className="card stack">
          <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{error?.message ?? 'Не удалось загрузить данные.'}</div>
          <div><button type="button" className="btn primary" onClick={reload}>Повторить</button></div>
        </div>
      )}
      {data && (
        <>
          {error && <div className="alert warn" role="status">{`Не удалось обновить данные: ${error.message} Показаны последние полученные.`}</div>}
          <div className="grid cols-2">{data.risks.map((r) => <RiskCard key={r.key} r={r} />)}</div>
        </>
      )}
    </div>
  );
}
