import { formatSum, dayLabel } from '@/lib/format';
import Decimal from 'decimal.js';

/**
 * График остатка денег по дням. Дни, когда денег не хватает (ниже нуля), отмечены красным кружком.
 * Цифры здесь нужны только для рисования; все суммы показываются из строк сервера.
 */
export function Chart({ points, daysInMonth = 30 }: { points: { day: number; closing: string }[]; daysInMonth?: number }) {
  if (points.length === 0) return <p className="muted">Данных для графика пока нет.</p>;
  const W = 640, H = 240, padL = 16, padR = 16, padT = 16, padB = 34;
  const vals = points.map((p) => Number(p.closing));
  const lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  const span = hi - lo || 1;
  const x = (i: number) => padL + (points.length === 1 ? (W - padL - padR) / 2 : (i * (W - padL - padR)) / (points.length - 1));
  const y = (v: number) => padT + ((hi - v) * (H - padT - padB)) / span;
  const path = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(vals[i]).toFixed(1)}`).join(' ');
  const negative = points.filter((_, i) => vals[i] < 0);
  const first = points[0], last = points[points.length - 1];
  const label = negative.length
    ? `График остатка денег с ${dayLabel(first.day, daysInMonth)} по ${dayLabel(last.day, daysInMonth)}. Денег не хватит в ${negative.length} дн.: остаток ниже нуля, самый низкий — ${formatSum(new Decimal(Math.min(...vals).toString()))}.`
    : `График остатка денег с ${dayLabel(first.day, daysInMonth)} по ${dayLabel(last.day, daysInMonth)}. Остаток всё время выше нуля, самый низкий — ${formatSum(new Decimal(Math.min(...vals).toString()))}.`;
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} preserveAspectRatio="xMidYMid meet">
        {lo < 0 && <rect x={padL} y={y(0)} width={W - padL - padR} height={H - padB - y(0)} className="chart-negzone" />}
        <line x1={padL} x2={W - padR} y1={y(0)} y2={y(0)} className="chart-zero" />
        <path d={path} className="chart-line" fill="none" />
        {points.map((p, i) => (
          <circle key={p.day} cx={x(i)} cy={y(vals[i])} r={vals[i] < 0 ? 5 : 2.5} className={vals[i] < 0 ? 'chart-neg' : 'chart-dot'} data-negative={vals[i] < 0 ? 'true' : 'false'}>
            <title>{`${dayLabel(p.day, daysInMonth)}: ${formatSum(new Decimal(p.closing))}`}</title>
          </circle>
        ))}
        <text x={padL} y={H - 10} className="chart-axis">{dayLabel(first.day, daysInMonth)}</text>
        <text x={W - padR} y={H - 10} textAnchor="end" className="chart-axis">{dayLabel(last.day, daysInMonth)}</text>
      </svg>
      <div className="muted small">Красная зона и красные кружки — дни, когда денег на счёте не хватает.</div>
    </div>
  );
}
