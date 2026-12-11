import Decimal from 'decimal.js';
import type { JournalRow } from '@/lib/admin-types';
import { formatSum } from '@/lib/format';

/** Таблица журнала: день, банк, что произошло, сумма проводки и как изменились деньги банка. Прокручивается внутри своей рамки. */
export function JournalTable({ rows }: { rows: JournalRow[] }) {
  return (
    <div className="table-wrap" data-testid="journal-scroll">
      <table className="table journal-table" data-testid="journal-table">
        <caption className="sr-only">Журнал проводок всех банков игры, новые сверху</caption>
        <thead>
          <tr>
            <th scope="col" className="num">День</th>
            <th scope="col">Банк</th>
            <th scope="col">Что произошло</th>
            <th scope="col" className="num">Сумма</th>
            <th scope="col" className="num">Деньги, ±</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const cash = r.cash === null ? null : new Decimal(r.cash);
            return (
              <tr key={r.seq} data-testid="journal-row" data-seq={r.seq}>
                <td data-col="day" className="num">{r.day}</td>
                <td data-col="bank">{r.bankName}</td>
                <td data-col="what">
                  <div>{r.memo}</div>
                  <div className="small muted">{r.kindLabel}</div>
                </td>
                <td data-col="amount" className="num">{formatSum(new Decimal(r.amount))}</td>
                <td data-col="cash" className={`num${cash ? (cash.isNegative() ? '' : ' plus') : ''}`}>
                  {cash === null ? '—' : `${cash.isNegative() ? '−' : '+'}${formatSum(cash.abs())}`}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
