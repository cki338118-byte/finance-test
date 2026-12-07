'use client';

import Decimal from 'decimal.js';
import type { EarningLineView, EarningsResponse } from '@/lib/api-types';
import { formatPercent, formatSum } from '@/lib/format';
import { useApi } from '@/lib/client/useApi';
import { HelpButton } from '@/components/HelpButton';
import { StatusBadge } from '@/components/StatusBadge';

const sum = (v: string) => formatSum(new Decimal(v));
const total = (lines: EarningLineView[], f: (l: EarningLineView) => string) => lines.reduce((s, l) => s.plus(f(l)), new Decimal(0));

function LinesTable({ kind, title, lines }: { kind: 'income' | 'expenses'; title: string; lines: EarningLineView[] }) {
  return (
    <section className="card stack">
      <h2>{title}</h2>
      <div className="table-wrap">
        <table className="table" data-table={kind}>
          <thead>
            <tr>
              <th scope="col">Статья</th>
              <th scope="col" className="num">Получено деньгами</th>
              <th scope="col" className="num">Начислено, но ещё не получено</th>
              <th scope="col" className="num">Ожидается в будущем</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.key} data-line={l.key}>
                <th scope="row">{l.label}</th>
                <td className="num">{sum(l.received)}</td>
                <td className="num">{sum(l.accruedUnpaid)}</td>
                <td className="num">{sum(l.expected)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Итого</th>
              <td className="num">{formatSum(total(lines, (l) => l.received))}</td>
              <td className="num">{formatSum(total(lines, (l) => l.accruedUnpaid))}</td>
              <td className="num">{formatSum(total(lines, (l) => l.expected))}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

function Ratio({ id, label, value }: { id: 'roa' | 'roe' | 'nim'; label: string; value: string | null }) {
  return (
    <div className="card" data-ratio={id}>
      <div className="muted small">{label}</div>
      <div className="kpi-value num">{value === null ? 'пока мало данных' : formatPercent(new Decimal(value))}</div>
      {value === null && <div className="muted small">Показатель появится через несколько дней игры: за один-два дня годовую доходность считать рано.</div>}
      <HelpButton term={id} />
    </div>
  );
}

/** «Сколько я зарабатываю»: доходы и расходы в трёх колонках, итоги, показатели доходности и светофор. */
export default function EarningsPage() {
  const { data, error, loading, reload } = useApi<EarningsResponse>('/api/bank/earnings', { pollMs: 5000 });
  if (loading) return <div className="stack"><h1>Сколько я зарабатываю</h1><p className="muted" role="status">Загружаем данные…</p></div>;
  if (!data) {
    return (
      <div className="stack">
        <h1>Сколько я зарабатываю</h1>
        <div className="card stack">
          <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{error?.message ?? 'Не удалось загрузить данные.'}</div>
          <div><button type="button" className="btn primary" onClick={reload}>Повторить</button></div>
        </div>
      </div>
    );
  }
  return (
    <div className="stack" data-earnings>
      <h1>Сколько я зарабатываю</h1>
      {error && <div className="alert warn" role="status">{`Не удалось обновить данные: ${error.message} Показаны последние полученные.`}</div>}

      <section className="card stack" data-testid="traffic">
        <div><StatusBadge status={data.traffic} word={data.trafficWord} /></div>
        <p>{data.todayText}</p>
        <div className="grid cols-2">
          <div><div className="muted small">Прибыль за месяц</div><div className="kpi-value num">{sum(data.monthProfit)}</div></div>
          <div><div className="muted small">Прибыль за всю игру</div><div className="kpi-value num">{sum(data.netProfit)}</div></div>
        </div>
      </section>

      <section className="card soft stack">
        <h2>Почему три колонки?</h2>
        <p>
          Банк считает проценты каждый день, но деньги по ним приходят и уходят только в день выплаты процентов. Поэтому часть заработанного пока лежит «на бумаге»:
          она уже начислена, но на счёт ещё не поступила. В прибыль банка она входит сразу, а в «Получено деньгами» попадёт позже.
        </p>
        <HelpButton term="accrued" label="Что такое «начислено»?" />
      </section>

      <LinesTable kind="income" title="Доходы" lines={data.income} />
      <LinesTable kind="expenses" title="Расходы" lines={data.expenses} />

      <section className="card stack">
        <h2>Итоги</h2>
        <ul className="plain-list">
          <li data-total="gross-interest">{`Процентная прибыль до расходов: ${sum(data.grossInterestProfit)}`}</li>
          <li data-total="net-interest">{`Чистая процентная прибыль (после процентов по депозитам): ${sum(data.netInterestProfit)}`}</li>
          <li data-total="net"><strong>{`Чистая прибыль: ${sum(data.netProfit)}`}</strong></li>
        </ul>
      </section>

      <div className="grid cols-3">
        <Ratio id="roa" label="Доходность имущества банка за год" value={data.roa} />
        <Ratio id="roe" label="Доходность денег владельцев за год" value={data.roe} />
        <Ratio id="nim" label="Процентная маржа за год" value={data.nim} />
      </div>
    </div>
  );
}
