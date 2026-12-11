'use client';

import { useState } from 'react';
import type { LoanOptionsResponse } from '@/lib/api-types';
import { useApi } from '@/lib/client/useApi';
import { Tabs } from '@/components/Tabs';
import { BondsPanel } from './BondsPanel';
import { LoanForm } from './LoanForm';

/** «Выдать кредит»: кредиты заёмщикам и облигации (покупка и продажа). */
export default function LendPage() {
  const { data, error, loading, reload } = useApi<LoanOptionsResponse>('/api/bank/loan-options', { pollMs: 10_000 });
  const [tab, setTab] = useState('loans');

  return (
    <div className="stack">
      <h1>Выдать кредит</h1>
      <Tabs tabs={[{ key: 'loans', label: 'Кредиты' }, { key: 'bonds', label: 'Облигации' }]} active={tab} onChange={setTab} label="Что выдать" />
      {loading && <p className="muted" role="status">Загружаем данные…</p>}
      {!data && !loading && (
        <div className="card stack">
          <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{error?.message ?? 'Не удалось загрузить данные.'}</div>
          <div><button type="button" className="btn primary" onClick={reload}>Повторить</button></div>
        </div>
      )}
      {data && (
        <div role="tabpanel" aria-labelledby={`tab-${tab}`}>
          {tab === 'loans' ? <LoanForm options={data} onDone={reload} /> : <BondsPanel bonds={data.bonds} onDone={reload} />}
        </div>
      )}
    </div>
  );
}
