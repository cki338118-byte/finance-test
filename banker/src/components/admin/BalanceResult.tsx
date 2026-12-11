import Decimal from 'decimal.js';
import { formatSum } from '@/lib/format';

export interface BalanceReport { ok: boolean; banks: { bankId: string; name: string; diff: string; subledgerDiffs: unknown[] }[] }

/** Итог проверки баланса словами: «Всё сходится» или у какого банка и на сколько не сходится. */
export function BalanceResult({ report }: { report: BalanceReport }) {
  const bad = report.banks.filter((b) => !new Decimal(b.diff).isZero() || b.subledgerDiffs.length > 0);
  return (
    <div className={`alert ${bad.length ? 'danger' : 'ok'}`} data-testid="balance-result" role="status">
      {bad.length === 0
        ? 'Всё сходится: у каждого банка активы равны обязательствам плюс капитал, а записи по сделкам совпадают с проводками.'
        : bad.map((b) => {
          const diff = new Decimal(b.diff);
          return (
            <p key={b.bankId}>
              {diff.isZero()
                ? `У банка «${b.name}» не сходятся записи по сделкам и проводкам.`
                : `У банка «${b.name}» не сходится на ${formatSum(diff.abs())}: активы не равны обязательствам плюс капитал.`}
            </p>
          );
        })}
    </div>
  );
}
