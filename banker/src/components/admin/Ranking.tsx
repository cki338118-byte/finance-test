import Decimal from 'decimal.js';
import type { AdminBankRow } from '@/lib/admin-types';
import { formatSum } from '@/lib/format';
import { rankBanks } from './BanksTable';

/** Итоговый рейтинг по прибыли: места по возрастанию, банки без лицензии — вне зачёта. */
export function Ranking({ banks }: { banks: AdminBankRow[] }) {
  return (
    <section className="card stack" data-testid="ranking" aria-labelledby="ranking-title">
      <h2 id="ranking-title">Итоговый рейтинг</h2>
      <div className="table-wrap">
        <table className="table">
          <caption className="sr-only">Места банков по прибыли</caption>
          <thead><tr><th scope="col">Место</th><th scope="col">Банк</th><th scope="col" className="num">Прибыль</th></tr></thead>
          <tbody>
            {rankBanks(banks).map(({ rank, bank }) => (
              <tr key={bank.id}>
                <td className="num">{rank ?? '—'}</td>
                <td>{bank.name}{rank === null && <div className="small muted">вне зачёта: лицензия отозвана</div>}</td>
                <td className="num">{formatSum(new Decimal(bank.totalProfit))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
