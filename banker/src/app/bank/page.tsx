'use client';

import Link from 'next/link';
import Decimal from 'decimal.js';
import type { OverviewResponse } from '@/lib/api-types';
import { formatSum } from '@/lib/format';
import { useApi } from '@/lib/client/useApi';
import { KpiCard } from '@/components/KpiCard';

const BIG_BUTTONS = [
  { href: '/bank/raise', label: 'Привлечь деньги' },
  { href: '/bank/lend', label: 'Выдать кредит' },
  { href: '/bank/market', label: 'Межбанковский рынок' },
  { href: '/bank/finance', label: 'Финансы и риски' },
];

const sum = (v: string) => formatSum(new Decimal(v));
const ICON = { danger: '✕', warn: '⚠', info: 'ℹ' } as const;

/** Главная страница банка: три ответа, девять показателей, четыре действия, платежи, предложения и новости. */
export default function BankHome() {
  const { data, error, loading, reload } = useApi<OverviewResponse>('/api/bank/overview', { pollMs: 4000 });

  if (loading) return <div className="stack"><h1>Главная</h1><p className="muted" role="status">Загружаем данные банка…</p></div>;
  if (!data) {
    return (
      <div className="stack">
        <h1>Главная</h1>
        <div className="card stack">
          <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{error?.message ?? 'Не удалось загрузить данные.'}</div>
          <div><button type="button" className="btn primary" onClick={reload}>Повторить</button></div>
        </div>
      </div>
    );
  }

  const healthy = data.alerts.length === 0;
  return (
    <div className="stack">
      <h1>Главная</h1>
      {error && <div className="alert warn" role="status">{`Не удалось обновить данные: ${error.message} Показаны последние полученные.`}</div>}

      <div className="grid cols-3">
        <section className="card" data-testid="answer-money"><h2>Сколько у меня денег?</h2><p>{data.threeAnswers.money}</p></section>
        <section className="card" data-testid="answer-earned"><h2>Сколько я заработал?</h2><p>{data.threeAnswers.earned}</p></section>
        <section className={`card ${healthy ? 'good' : 'bad'}`} data-testid="answer-problems">
          <h2>Какие проблемы могут возникнуть?</h2>
          <p>{healthy ? <span aria-hidden="true">✓ </span> : <span aria-hidden="true">⚠ </span>}{data.threeAnswers.problems}</p>
        </section>
      </div>

      {data.alerts.length > 0 && (
        <div className="stack">
          {data.alerts.map((a, i) => (
            <div key={`${a.code}-${i}`} className={`alert ${a.severity}`} data-testid={a.code === 'gap' ? 'gap-alert' : undefined}>
              <span aria-hidden="true">{ICON[a.severity]} </span>{a.message}
              {a.code === 'gap' && <> <Link href="/bank/calendar" className="what-to-do">Что делать</Link></>}
            </div>
          ))}
          {data.gapAdvice.filter((g) => g.cheapest).map((g) => (
            <div key={g.startDay} className="alert info">
              {`Самый выгодный способ закрыть нехватку денег: ${g.cheapest!.title.toLowerCase()} — это обойдётся примерно в ${sum(g.cheapest!.cost)}.`}
            </div>
          ))}
        </div>
      )}

      <div className="grid cols-4">
        {BIG_BUTTONS.map((b) => <Link key={b.href} href={b.href} className="btn big primary">{b.label}</Link>)}
      </div>

      <div className="grid cols-3">
        {data.kpis.map((k) => (
          <KpiCard key={k.key} label={k.label} value={k.unit === 'count' ? k.value : sum(k.value)} status={k.status} help={k.help} />
        ))}
      </div>

      {data.offers.length > 0 && (
        <div className="stack">
          {data.offers.map((o) => (
            <div key={o.id} className="card" data-testid="offer">
              <h2>Предложение крупного вкладчика</h2>
              <p>{o.text}</p>
              <Link href="/bank/raise" className="btn primary">Посмотреть и принять</Link>
            </div>
          ))}
        </div>
      )}

      <div className="grid cols-2">
        <section className="card" data-testid="upcoming">
          <h2>Ближайшие платежи</h2>
          {data.upcoming.length === 0 ? <p className="muted">В ближайший месяц платежей нет.</p> : (
            <ul className="flows">
              {data.upcoming.map((u, i) => (
                <li key={i} className="num">{`${u.dayLabel} · ${u.direction === 'in' ? '+' : '−'}${sum(u.amount)} — ${u.memo}`}</li>
              ))}
            </ul>
          )}
          <Link href="/bank/calendar">Открыть календарь денег</Link>
        </section>
        <section className="card" data-testid="news">
          <h2>Последние новости</h2>
          {!data.news || data.news.length === 0 ? <p className="muted">Новостей пока нет.</p> : (
            <ul className="flows">
              {data.news.map((n) => <li key={n.id}><span className="muted small">{`День ${n.day}. `}</span>{n.text}</li>)}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
