import type { Level } from '@/lib/api-types';
import { HelpButton } from './HelpButton';
import { StatusBadge } from './StatusBadge';

/** Карточка показателя: название, крупное значение, состояние и пояснение. */
export function KpiCard({ label, value, status, help }: { label: string; value: string; status: Level; help: string }) {
  return (
    <div className="card kpi" data-kpi={help}>
      <div className="muted small">{label}</div>
      <div className="kpi-value num">{value}</div>
      <StatusBadge status={status} />
      <HelpButton term={help} />
    </div>
  );
}
