'use client';

import Link from 'next/link';
import Decimal from 'decimal.js';
import { useState } from 'react';
import type { FinanceResponse, NormView, OverviewResponse, PartyRow } from '@/lib/api-types';
import { formatPercent, formatSum } from '@/lib/format';
import { useApi } from '@/lib/client/useApi';
import { HelpButton } from '@/components/HelpButton';
import { StatusBadge } from '@/components/StatusBadge';
import { Tabs } from '@/components/Tabs';

const TABS = [
  { key: 'obligations', label: 'Обязательства' },
  { key: 'payments', label: 'Предстоящие платежи' },
  { key: 'norms', label: 'Нормативы' },
  { key: 'fines', label: 'Штрафы' },
  { key: 'debtors', label: 'Дебиторы' },
  { key: 'creditors', label: 'Кредиторы' },
  { key: 'loans', label: 'Кредитные риски' },
  { key: 'gaps', label: 'Разрывы' },
];

const sum = (v: string) => formatSum(new Decimal(v));

function Norm({ n }: { n: NormView }) {
  return (
    <article className={`card stack norm ${n.status}`} data-norm={n.key} data-status={n.status}>
      <div className="row between">
        <h3>{n.label}</h3>
        <StatusBadge status={n.status} />
      </div>
      <p>{n.valueText}</p>
      {!n.ok && (
        <>
          <p>{n.message}</p>
          <p><strong>{`Штраф за день: ${sum(n.finePerDay)}`}</strong>{n.mode === 'forbid' ? ' Нарушать этот норматив нельзя: такие операции блокируются.' : ''}</p>
        </>
      )}
      <HelpButton term={n.help} />
    </article>
  );
}

function PartyTable({ title, hint, rows, testId, empty }: { title: string; hint: string; rows: PartyRow[]; testId: string; empty: string }) {
  return (
    <section className="card stack" data-testid={testId}>
      <h2>{title}</h2>
      <p className="muted">{hint}</p>
      {rows.length === 0 ? <p className="muted">{empty}</p> : (
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">{title}</caption>
            <thead><tr><th scope="col">Кто</th><th scope="col" className="num">Сумма</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} data-party={r.key}><th scope="row">{r.name}</th><td className="num">{sum(r.amount)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Gaps() {
  const { data, error, loading } = useApi<OverviewResponse>('/api/bank/overview', { pollMs: 5000 });
  if (loading) return <p className="muted" role="status">Загружаем данные…</p>;
  if (!data) return <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{error?.message}</div>;
  if (data.gapAdvice.length === 0) return <div className="alert ok"><span aria-hidden="true">✓ </span>Разрывов не предвидится: денег хватает на все платежи до конца игры.</div>;
  return (
    <div className="stack">
      {data.gapAdvice.map((g) => (
        <div key={g.startDay} className="alert danger stack" data-gap>
          <strong>{g.message}</strong>
          {g.cheapest && <span>{`Самый выгодный способ: ${g.cheapest.title.toLowerCase()} — примерно ${sum(g.cheapest.cost)}.`}</span>}
        </div>
      ))}
      <div><Link href="/bank/calendar" className="btn primary">Открыть календарь денег</Link></div>
    </div>
  );
}

/** «Финансы и риски»: обязательства, платежи, нормативы, штрафы, кредитные риски и разрывы. */
export default function FinancePage() {
  const { data, error, loading, reload } = useApi<FinanceResponse>('/api/bank/finance', { pollMs: 5000 });
  const [tab, setTab] = useState('obligations');

  return (
    <div className="stack">
      <h1>Финансы</h1>
      <p className="muted">Всё, что банк должен, что ему должны, какие правила он выполняет и за что платил штрафы.</p>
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
          <div className="card soft">
            {`Деньги: ${sum(data.cash)} · обязательный резерв: ${sum(data.reserveRequired)} · свободные деньги: ${sum(data.freeCash)}.`}
            {' '}<HelpButton term="reserve_required" label="Что такое резерв?" />
          </div>
          <Tabs tabs={TABS} active={tab} onChange={setTab} label="Разделы финансов" />
          <div role="tabpanel" aria-labelledby={`tab-${tab}`} className="stack">
            {tab === 'obligations' && (data.obligations.length === 0 ? <p className="muted">Обязательств нет.</p> : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th scope="col">Что это</th><th scope="col" className="num">Сумма</th><th scope="col">Вернуть</th><th scope="col">Проценты</th><th scope="col" className="num">Начислено, не выплачено</th></tr></thead>
                  <tbody>
                    {data.obligations.map((o) => (
                      <tr key={o.id} data-obligation={o.id}>
                        <th scope="row">{o.title}</th><td className="num">{sum(o.amount)}</td><td>{o.maturityLabel}</td><td>{o.interestText}</td><td className="num">{sum(o.accruedUnpaid)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}

            {tab === 'payments' && (data.payments.length === 0 ? <p className="muted">Платежей в ближайший месяц нет.</p> : (
              <ul className="flows">
                {data.payments.map((p, i) => (
                  <li key={i} data-payment className="num">{`${p.dayLabel} · ${p.direction === 'in' ? '+' : '−'}${sum(p.amount)} — ${p.memo}`}</li>
                ))}
              </ul>
            ))}

            {tab === 'debtors' && (
              <PartyTable testId="debtors" title="Дебиторы: кто должен нам" hint="Кому банк дал деньги: заёмщики, другие банки, государство (облигации). Сумма — сколько выдано и ещё не вернулось."
                rows={data.parties.debtors} empty="Вам пока никто не должен." />
            )}
            {tab === 'creditors' && (
              <PartyTable testId="creditors" title="Кредиторы: кому должны мы" hint="У кого банк взял деньги: вкладчики, владельцы текущих счетов, инвесторы, другие банки, регулятор. Сумма — сколько привлечено и ещё не возвращено."
                rows={data.parties.creditors} empty="Вы пока никому не должны." />
            )}

            {tab === 'norms' && <div className="grid cols-2">{data.norms.map((n) => <Norm key={n.key} n={n} />)}</div>}

            {tab === 'fines' && (
              <>
                {data.fines.length === 0 ? <p className="muted">Штрафов нет.</p> : (
                  <ul className="plain-list">
                    {data.fines.map((f, i) => (
                      <li key={i} data-fine>
                        <strong>{`${f.dayLabel} · ${f.label} · ${sum(f.fine)}`}</strong><br />
                        <span>{f.reason}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <p><strong>{`Всего штрафов: ${sum(data.totalFines)}`}</strong></p>
              </>
            )}

            {tab === 'loans' && (data.loans.length === 0 ? <p className="muted">Выданных кредитов нет.</p> : (
              <>
                <div className="table-wrap">
                  <table className="table">
                    <thead><tr><th scope="col">Заёмщик</th><th scope="col">Рейтинг</th><th scope="col" className="num">Сумма</th><th scope="col" className="num">Ставка</th><th scope="col">Вернут</th><th scope="col" className="num">Резерв под потери</th><th scope="col">Залог</th></tr></thead>
                    <tbody>
                      {data.loans.map((l) => (
                        <tr key={l.id} data-loan={l.id}>
                          <th scope="row">{l.borrowerName}</th><td>{`${l.rating} — ${l.ratingWord}`}</td><td className="num">{sum(l.amount)}</td>
                          <td className="num">{formatPercent(new Decimal(l.rate))}</td><td>{l.maturityLabel}</td><td className="num">{sum(l.reserve)}</td><td>{l.collateralLabel}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p><Link href="/bank/risks">Как эти кредиты влияют на риски</Link></p>
              </>
            ))}

            {tab === 'gaps' && <Gaps />}
          </div>
        </>
      )}
    </div>
  );
}
