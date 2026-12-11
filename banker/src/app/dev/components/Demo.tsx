'use client';

import { useState } from 'react';
import type { PreviewView } from '@/lib/api-types';
import { AmountField } from '@/components/AmountField';
import { Chart } from '@/components/Chart';
import { HelpButton } from '@/components/HelpButton';
import { KpiCard } from '@/components/KpiCard';
import { PreviewCard } from '@/components/PreviewCard';
import { StatusBadge } from '@/components/StatusBadge';
import { Tabs } from '@/components/Tabs';
import { TermField } from '@/components/TermField';
import { Toast } from '@/components/Toast';
import { Warnings } from '@/components/Warnings';

const snap = (cash: string, free: string, month: string) => ({
  cash, freeCash: free, reserveRequired: '0.00', hqla: cash, monthProfit: month,
  norms: [{ key: 'car', label: 'Достаточность капитала', value: '0.11', limit: '0.12', direction: 'min' as const, ok: false, shortfall: '1000000000.00', mode: 'allow' as const, message: '' }],
});

const SAMPLE: PreviewView = {
  ok: true, blockers: [], warnings: [{ code: 'tight', severity: 'warn', message: 'После операции свободных денег останется мало.' }],
  headline: 'Вы привлечёте 200 млрд сумов на 30 дней под 18% годовых. Проценты составят 2,959 млрд сумов. Возврат основной суммы — 30-го числа.',
  terms: { amount: '200000000000.00', rate: '0.18', termDays: 30, startDay: 1, maturityDay: 30, totalInterest: '2959000000.00', interestDays: [25], principalDay: 30 },
  flows: [
    { day: 25, direction: 'out', amount: '2465000000.00', memo: 'Проценты по депозиту предприятий' },
    { day: 30, direction: 'out', amount: '200000000000.00', memo: 'Возврат депозита предприятий' },
  ],
  before: snap('100000000000.00', '90000000000.00', '1000000000.00'),
  after: snap('300000000000.00', '280000000000.00', '1000000000.00'),
  normImpact: [{ key: 'car', before: '0.13', after: '0.11', violated: true, newViolation: true, finePerDay: '500000000.00' }],
  profit: { thisMonth: '0.00', untilMaturity: '2959000000.00' }, loan: null, termsHash: 'a'.repeat(64),
};

const REFUSED: PreviewView = {
  ...SAMPLE, ok: false, headline: '', flows: [], warnings: [],
  blockers: [{ code: 'daily_limit', message: 'Сегодня можно привлечь ещё не больше 100 млрд сумов.' }],
};

const SERIES = Array.from({ length: 16 }, (_, i) => {
  const day = 15 + i;
  const v = day >= 21 && day <= 26 ? -80_000_000_000 : 20_000_000_000 + i * 1_000_000_000;
  return { day, closing: `${v}.00` };
});

export function Demo() {
  const [amount, setAmount] = useState('');
  const [term, setTerm] = useState(30);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const [confirms, setConfirms] = useState(0);
  const [cancels, setCancels] = useState(0);
  const [tab, setTab] = useState('loans');
  const [toast, setToast] = useState(false);
  return (
    <main className="page stack">
      <h1>Проверка общих компонентов</h1>

      <section id="help-demo" className="card"><HelpButton term="car" /></section>
      <section id="amount-demo" className="card"><AmountField label="Сумма" value={amount} onChange={setAmount} /></section>
      <section id="term-demo" className="card">
        <TermField min={7} max={60} value={term} onChange={setTerm} />
        <span data-testid="term-value">{term}</span>
      </section>
      <section id="status-demo" className="card row">
        <StatusBadge status="green" /><StatusBadge status="yellow" /><StatusBadge status="red" />
      </section>
      <section id="kpi-demo"><KpiCard label="Свободные деньги" value="2,959 млрд сумов" status="green" help="free_cash" /></section>
      <section id="warnings-demo">
        <Warnings items={[
          { code: 'w', severity: 'warn', message: 'Норматив выполняется с небольшим запасом.' },
          { code: 'gap', severity: 'danger', message: 'ОПАСНОСТЬ! 21-го числа вашему банку не хватит 80 млрд сумов для возврата депозита.' },
        ]} />
      </section>
      <section className="card row">
        <label><input type="checkbox" data-testid="busy-toggle" checked={busy} onChange={(e) => setBusy(e.target.checked)} /> Идёт отправка</label>
        <label><input type="checkbox" data-testid="refused-toggle" checked={refused} onChange={(e) => setRefused(e.target.checked)} /> Движок отказал</label>
        <span>Подтверждений: <b data-testid="confirm-count">{confirms}</b></span>
        <span>Отмен: <b data-testid="cancel-count">{cancels}</b></span>
      </section>
      <div id="preview-demo">
        <PreviewCard preview={refused ? REFUSED : SAMPLE} busy={busy} onConfirm={() => setConfirms((n) => n + 1)} onCancel={() => setCancels((n) => n + 1)} />
      </div>
      <section id="tabs-demo" className="card">
        <Tabs tabs={[{ key: 'loans', label: 'Кредиты' }, { key: 'bonds', label: 'Облигации' }]} active={tab} onChange={setTab} />
        <div role="tabpanel" data-testid="tab-body">{tab === 'loans' ? 'Кредиты' : 'Облигации'}</div>
      </section>
      <section id="chart-demo" className="card"><Chart points={SERIES} /></section>
      <section id="toast-demo"><button type="button" className="btn" onClick={() => setToast(true)}>Показать уведомление</button></section>
      {toast && <Toast message="Готово! Деньги привлечены." onClose={() => setToast(false)} />}
    </main>
  );
}
