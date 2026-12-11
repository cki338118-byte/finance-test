'use client';

import Decimal from 'decimal.js';
import type { RatingResponse } from '@/lib/api-types';
import { formatSum } from '@/lib/format';
import { useApi } from '@/lib/client/useApi';

/** «Рейтинг»: места команд по чистой прибыли; банк без лицензии — внизу и вне зачёта. */
export default function RatingPage() {
  const { data, error, loading, reload } = useApi<RatingResponse>('/api/rating', { pollMs: 5000 });
  const counted = data ? data.rows.filter((r) => r.rank !== null).length : 0;
  return (
    <div className="stack">
      <h1>Рейтинг</h1>
      <p className="muted">Команды по чистой прибыли за игру. Взносы акционеров в прибыль не входят; банки без лицензии в зачёт не идут.</p>
      {loading && <p className="muted" role="status">Загружаем данные…</p>}
      {!data && !loading && error?.code === 'rating_hidden' && (
        <div className="card soft"><p>{error.message}</p><p className="muted small">Итоги появятся, когда преподаватель откроет рейтинг или закроет игру.</p></div>
      )}
      {!data && !loading && error?.code !== 'rating_hidden' && (
        <div className="card stack">
          <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{error?.message ?? 'Не удалось загрузить данные.'}</div>
          <div><button type="button" className="btn primary" onClick={reload}>Повторить</button></div>
        </div>
      )}
      {data && (
        <>
          <p><strong>{data.myRank ? `Вы на ${data.myRank}-м месте из ${counted}.` : 'Ваш банк вне зачёта: лицензия отозвана.'}</strong></p>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th scope="col">Место</th><th scope="col">Команда</th><th scope="col" className="num">Чистая прибыль</th></tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.name} data-rank-row data-mine={r.mine ? 'true' : 'false'} aria-current={r.mine ? 'true' : undefined} className={r.mine ? 'mine' : undefined}>
                    <td>{r.rank ?? '—'}</td>
                    <th scope="row">{r.name}{r.mine && <span className="muted"> (вы)</span>}{r.note && <div className="muted small">{r.note}</div>}</th>
                    <td className="num">{formatSum(new Decimal(r.netProfit))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
