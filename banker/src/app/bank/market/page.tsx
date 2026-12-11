'use client';

import Decimal from 'decimal.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Level, MarketOrderView, MarketResponse } from '@/lib/api-types';
import { formatPercent, formatSum, plural } from '@/lib/format';
import { billionsToSum, percentToRate } from '@/lib/units';
import { ApiFailure, api, newKey } from '@/lib/client/api';
import { useApi } from '@/lib/client/useApi';
import { AmountField } from '@/components/AmountField';
import { HelpButton } from '@/components/HelpButton';
import { StatusBadge } from '@/components/StatusBadge';
import { TermField } from '@/components/TermField';
import { Toast } from '@/components/Toast';

const sum = (v: string) => formatSum(new Decimal(v));
const RELIABILITY: Record<Level, string> = { green: 'надёжный банк', yellow: 'есть вопросы', red: 'рискованный банк' };

/** Сумма в млрд для поля ввода: не больше трёх знаков, остаток отбрасывается вниз. */
function toBillions(value: string): string {
  return new Decimal(value).div(1e9).toDecimalPlaces(3, Decimal.ROUND_DOWN).toString().replace('.', ',');
}

type Field = 'amount' | 'rate' | 'term' | 'general';
const FIELD_OF: Record<string, Field> = { bad_amount: 'amount', bad_lot: 'amount', bad_rate: 'rate', bad_term: 'term' };

// ---------------------------------------------------------------- новая заявка

function OrderForm({ data, onPlaced }: { data: MarketResponse; onPlaced: (text: string) => void }) {
  const [side, setSide] = useState<'offer' | 'request'>('offer');
  const [amount, setAmount] = useState('');
  const [ratePct, setRatePct] = useState('');
  const [term, setTerm] = useState(7);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field: Field; message: string } | null>(null);
  const keyRef = useRef<string | null>(null);
  const inflight = useRef(false);

  useEffect(() => { keyRef.current = null; }, [side, amount, ratePct, term]);

  // готовая заявка из календаря: /bank/market?side=request&amount=80&rate=17&term=6 (сумма в млрд, ставка в процентах)
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const s = q.get('side');
    if (s !== 'offer' && s !== 'request') return;
    setSide(s);
    const a = q.get('amount');
    const r = q.get('rate');
    const t = Number(q.get('term'));
    if (a && /^\d{1,12}(\.\d{1,3})?$/.test(a)) setAmount(a.replace('.', ','));
    if (r && /^\d{1,2}(\.\d{1,4})?$/.test(r)) setRatePct(r.replace('.', ','));
    if (Number.isInteger(t) && t >= 1 && t <= 30) setTerm(t);
  }, []);

  async function submit() {
    if (inflight.current) return;
    const sumValue = billionsToSum(amount);
    const rate = percentToRate(ratePct);
    if (!sumValue) { setError({ field: 'amount', message: amount.trim() ? 'Введите сумму числом, например 10.' : 'Укажите сумму заявки.' }); return; }
    if (!rate) { setError({ field: 'rate', message: ratePct.trim() ? 'Введите ставку числом, например 16.' : 'Укажите ставку.' }); return; }
    inflight.current = true;
    setBusy(true);
    setError(null);
    const key = (keyRef.current ??= newKey());
    try {
      await api('/api/market/place', { method: 'POST', body: { side, amount: sumValue, rate, termDays: term, idempotencyKey: key } });
      keyRef.current = null;
      setAmount('');
      onPlaced(`Заявка размещена. Другие банки увидят её в течение нескольких секунд.`);
    } catch (e) {
      const f = e as ApiFailure;
      if (f.status !== 0) keyRef.current = null;
      setError({ field: FIELD_OF[f.code] ?? 'general', message: f.message });
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  }

  const err = (f: Field) => (error?.field === f ? error.message : null);
  return (
    <section id="order-form" className="card stack">
      <h2>Новая заявка</h2>
      <fieldset className="field">
        <legend>Что вы хотите</legend>
        <label className="choice">
          <input type="radio" name="side" value="offer" checked={side === 'offer'} onChange={() => setSide('offer')} />
          <span><strong>Дам в долг</strong><span className="hint">У вас есть лишние деньги: другой банк возьмёт их и заплатит проценты.</span></span>
        </label>
        <label className="choice">
          <input type="radio" name="side" value="request" checked={side === 'request'} onChange={() => setSide('request')} />
          <span><strong>Нужны деньги</strong><span className="hint">Вам не хватает денег: другой банк даст их в долг, а вы заплатите проценты.</span></span>
        </label>
      </fieldset>
      <div data-field="amount"><AmountField label="Сумма" value={amount} onChange={setAmount} error={err('amount')} hint={`Не меньше ${sum(data.minLot)}.`} /></div>
      <div className="field" data-field="rate">
        <label htmlFor="order-rate">Ставка, % годовых</label>
        <input id="order-rate" name="rate" type="text" inputMode="decimal" autoComplete="off" value={ratePct} placeholder="например, 16"
          aria-invalid={err('rate') ? 'true' : undefined} onChange={(e) => setRatePct(e.target.value)} />
        {err('rate') && <div className="error" role="alert">{err('rate')}</div>}
      </div>
      <div data-field="term">
        <TermField label="Срок займа" min={1} max={30} value={term} onChange={setTerm} />
        {err('term') && <div className="error" role="alert">{err('term')}</div>}
      </div>
      {err('general') && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{err('general')}</div>}
      <p className="muted small">Деньги под заявку заранее не списываются: проверка и сделка происходят в момент, когда другой банк её принимает.</p>
      <div><button type="button" className="btn primary" disabled={busy} onClick={submit}>{busy ? 'Размещаем…' : 'Разместить заявку'}</button></div>
    </section>
  );
}

// ---------------------------------------------------------------- чужая заявка

function OrderCard({ order, onTaken }: { order: MarketOrderView; onTaken: (text: string) => void }) {
  const [custom, setCustom] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keys = useRef(new Map<string, string>());
  const inflight = useRef(false);
  const value = custom ?? toBillions(order.remaining);
  const partial = new Decimal(order.remaining).lt(order.amount);

  async function take() {
    if (inflight.current) return;
    const amountSum = billionsToSum(value);
    if (!amountSum) { setError(value.trim() ? 'Введите сумму числом, например 4.' : 'Укажите сумму.'); return; }
    inflight.current = true;
    setBusy(true);
    setError(null);
    const k = `${order.id}:${amountSum}`;
    const key = keys.current.get(k) ?? newKey();
    keys.current.set(k, key);
    try {
      await api('/api/market/take', { method: 'POST', body: { orderId: order.id, amount: amountSum, idempotencyKey: key } });
      keys.current.delete(k);
      setCustom(null);
      onTaken(`Заявка принята: ${order.explain}`);
    } catch (e) {
      const f = e as ApiFailure;
      if (f.status !== 0) keys.current.delete(k);
      setError(f.status === 0 ? `${f.message} Нажмите «Принять» ещё раз: сделка не будет проведена дважды.` : f.message);
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  }

  return (
    <article className="card stack order" data-order={order.id}>
      <div className="row between">
        <h3>{order.bankName}</h3>
        <StatusBadge status={order.reliability} word={RELIABILITY[order.reliability]} />
      </div>
      <p><strong>{order.sideText}</strong>{` · ${formatPercent(new Decimal(order.rate))} годовых · на ${order.termDays} ${plural(order.termDays, 'день', 'дня', 'дней')}`}</p>
      <p className="muted small">{partial ? `Заявка на ${sum(order.amount)}, осталось ${sum(order.remaining)}.` : `Сумма заявки: ${sum(order.remaining)}.`}</p>
      <p>{order.explain}</p>
      <AmountField label="Сколько принять" value={value} onChange={setCustom} />
      {error && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{error}</div>}
      <div><button type="button" className="btn primary" disabled={busy} onClick={take}>{busy ? 'Проводим…' : 'Принять'}</button></div>
    </article>
  );
}

// ---------------------------------------------------------------- моя заявка

function MineCard({ order, onCancelled }: { order: MarketOrderView; onCancelled: (text: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function cancel() {
    setBusy(true);
    setError(null);
    try {
      await api('/api/market/cancel', { method: 'POST', body: { orderId: order.id } });
      onCancelled('Заявка снята.');
    } catch (e) {
      setError((e as ApiFailure).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="card stack order" data-mine={order.id}>
      <p><strong>{order.sideText}</strong>{` · ${formatPercent(new Decimal(order.rate))} годовых · на ${order.termDays} ${plural(order.termDays, 'день', 'дня', 'дней')}`}</p>
      <p>{order.explain}</p>
      {error && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{error}</div>}
      <div><button type="button" className="btn" disabled={busy} onClick={cancel}>Снять</button></div>
    </article>
  );
}

// ---------------------------------------------------------------- страница

/** «Межбанковский рынок»: доска заявок других банков, свои заявки и форма новой заявки. */
export default function MarketPage() {
  const { data, error, loading, reload } = useApi<MarketResponse>('/api/market', { pollMs: 4000 });
  const [toast, setToast] = useState<string | null>(null);
  const done = useCallback((text: string) => { setToast(text); reload(); }, [reload]);

  return (
    <div className="stack">
      <h1>Межбанковский рынок</h1>
      <p className="muted">Банки одалживают друг другу деньги на несколько дней. Разместите свою заявку или примите чужую. <HelpButton term="interbank" label="Что это такое?" /></p>
      {loading && <p className="muted" role="status">Загружаем заявки…</p>}
      {!data && !loading && (
        <div className="card stack">
          <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{error?.message ?? 'Не удалось загрузить данные.'}</div>
          <div><button type="button" className="btn primary" onClick={reload}>Повторить</button></div>
        </div>
      )}
      {data && (
        <>
          {error && <div className="alert warn" role="status">{`Не удалось обновить доску: ${error.message} Показаны последние полученные данные.`}</div>}
          <div className="card soft">{`Деньги на счёте: ${sum(data.cash)}.`}</div>

          {data.best.length > 0 && (
            <section className="card" data-testid="best">
              <h2>Лучшие ставки сейчас</h2>
              <ul className="flows">
                {data.best.map((b) => (
                  <li key={b.termDays}>
                    {`${b.termDays} ${plural(b.termDays, 'день', 'дня', 'дней')}: `}
                    {b.bestOffer ? `дают в долг от ${formatPercent(new Decimal(b.bestOffer))}` : 'никто не даёт'}
                    {', '}
                    {b.bestRequest ? `просят до ${formatPercent(new Decimal(b.bestRequest))}` : 'никто не просит'}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="stack">
            <h2>Заявки других банков</h2>
            {data.orders.length === 0 && <p className="muted">Заявок других банков пока нет.</p>}
            <div className="grid cols-2">
              {data.orders.map((o) => <OrderCard key={o.id} order={o} onTaken={done} />)}
            </div>
          </section>

          <section className="stack">
            <h2>Мои заявки</h2>
            {data.mine.length === 0 && <p className="muted">У вас нет открытых заявок.</p>}
            <div className="grid cols-2">
              {data.mine.map((o) => <MineCard key={o.id} order={o} onCancelled={done} />)}
            </div>
          </section>

          <OrderForm data={data} onPlaced={done} />
        </>
      )}
      {toast && <Toast message={toast} onClose={() => setToast(null)} />}
    </div>
  );
}
