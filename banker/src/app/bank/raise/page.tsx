'use client';

import Link from 'next/link';
import Decimal from 'decimal.js';
import { useEffect, useMemo, useState } from 'react';
import type { InstrumentsResponse, InstrumentView } from '@/lib/api-types';
import { formatPercent, formatSum } from '@/lib/format';
import { billionsToSum } from '@/lib/units';
import { ApiFailure, api } from '@/lib/client/api';
import { useApi } from '@/lib/client/useApi';
import { usePreview } from '@/lib/client/usePreview';
import { AmountField } from '@/components/AmountField';
import { HelpButton } from '@/components/HelpButton';
import { PreviewCard } from '@/components/PreviewCard';
import { TermField } from '@/components/TermField';

const HELP_TERM: Record<string, string> = { repo: 'repo', interbank: 'interbank', capital: 'equity', current_account: 'deposits', deposit_retail: 'deposits', deposit_corp: 'deposits', bond_issue: 'deposits' };
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function rateText(i: InstrumentView): string {
  if (i.key === 'capital') return 'Проценты платить не нужно.';
  if (i.key === 'interbank') return 'Ставку и срок вы согласуете с другим банком на общей доске заявок.';
  if (i.rate) return `Банк заплатит ${formatPercent(new Decimal(i.rate))} годовых.`;
  if (i.rateByTerm?.length) {
    const pick = i.rateByTerm.find((x) => x.days === 30) ?? i.rateByTerm[0];
    return `Банк заплатит ${formatPercent(new Decimal(pick.rate))} годовых при сроке ${pick.days} дней (на другие сроки ставка другая).`;
  }
  return '';
}

function limitText(i: InstrumentView): string {
  if (i.key === 'repo') return i.maxAmount ? `Можно получить до ${formatSum(new Decimal(i.maxAmount))}.` : '';
  if (i.key === 'capital') return i.limitLeft ? `Акционеры могут внести ещё до ${formatSum(new Decimal(i.limitLeft))}.` : '';
  if (i.limitLeft === null) return '';
  return `Сегодня можно привлечь ещё до ${formatSum(new Decimal(i.limitLeft))}.`;
}

type Selection = { type: 'instrument'; key: InstrumentView['key'] } | { type: 'offer'; id: string } | null;

/** «Привлечь деньги»: карточки способов, форма с живым предпросмотром и подтверждением. */
export default function RaisePage() {
  const { data, error: loadError, loading, reload } = useApi<InstrumentsResponse>('/api/bank/instruments', { pollMs: 10_000 });
  const [sel, setSel] = useState<Selection>(null);
  const [amount, setAmount] = useState('');
  const [term, setTerm] = useState(30);
  const [fx, setFx] = useState(false);
  const [offerBusy, setOfferBusy] = useState<string | null>(null);
  const [offerError, setOfferError] = useState<string | null>(null);

  const instrument = sel?.type === 'instrument' ? data?.instruments.find((i) => i.key === sel.key) ?? null : null;
  const offer = sel?.type === 'offer' ? data?.offers.find((o) => o.id === sel.id) ?? null : null;

  const input = useMemo<Record<string, unknown> | null>(() => {
    if (offer) return { type: 'accept_offer', offerId: offer.id };
    if (!instrument) return null;
    const sum = billionsToSum(amount);
    if (!sum) return null;
    switch (instrument.key) {
      case 'deposit_retail': case 'deposit_corp': case 'bond_issue':
        return { type: 'raise', instrument: instrument.key, amount: sum, termDays: term, ...(fx ? { fx: true } : {}) };
      case 'current_account': return { type: 'raise', instrument: 'current_account', amount: sum };
      case 'repo': return { type: 'repo', amount: sum, termDays: term };
      case 'capital': return { type: 'capital', amount: sum };
      default: return null;
    }
  }, [instrument, offer, amount, term, fx]);

  const flow = usePreview(input, { onDone: reload });

  function pick(i: InstrumentView) {
    flow.reset();
    setSel({ type: 'instrument', key: i.key });
    setAmount('');
    setFx(false);
    if (i.termMin !== null && i.termMax !== null) setTerm(clamp(i.key === 'repo' ? 7 : 30, i.termMin, i.termMax));
  }
  async function declineOfferCard(id: string) {
    if (offerBusy) return;
    setOfferBusy(id);
    setOfferError(null);
    try {
      await api('/api/bank/offers/decline', { method: 'POST', body: { offerId: id } });
      if (sel?.type === 'offer' && sel.id === id) setSel(null);
      reload();
    } catch (e) {
      setOfferError((e as ApiFailure).message);
    } finally {
      setOfferBusy(null);
    }
  }
  function pickOffer(id: string) {
    flow.reset();
    setSel({ type: 'offer', id });
  }
  // принятое предложение исчезает из списка — выбор сбрасывается
  useEffect(() => { if (sel?.type === 'offer' && data && !data.offers.some((o) => o.id === sel.id) && !flow.done) setSel(null); }, [data, sel, flow.done]);

  if (loading) return <div className="stack"><h1>Привлечь деньги</h1><p className="muted" role="status">Загружаем данные…</p></div>;
  if (!data) {
    return (
      <div className="stack">
        <h1>Привлечь деньги</h1>
        <div className="card stack">
          <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{loadError?.message ?? 'Не удалось загрузить данные.'}</div>
          <div><button type="button" className="btn primary" onClick={reload}>Повторить</button></div>
        </div>
      </div>
    );
  }

  const blocked = flow.preview && !flow.preview.ok ? flow.preview.blockers[0]?.message ?? null : null;
  const hasTerm = instrument && instrument.termMin !== null && instrument.termMax !== null;
  const title = offer ? 'Предложение крупного вкладчика' : instrument?.title;

  return (
    <div className="stack">
      <h1>Привлечь деньги</h1>
      <p className="muted">Выберите, откуда банк возьмёт деньги. Прежде чем что-то произойдёт, вы увидите все условия и сможете отказаться.</p>

      {offerError && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{offerError}</div>}
      {data.offers.map((o) => (
        <div key={o.id} className="card" data-testid="offer">
          <h2>Предложение крупного вкладчика</h2>
          <p>{o.text}</p>
          <div className="row">
            <button type="button" className="btn primary" onClick={() => pickOffer(o.id)}>Принять</button>
            <button type="button" className="btn" disabled={offerBusy === o.id} onClick={() => declineOfferCard(o.id)}>Отклонить</button>
          </div>
        </div>
      ))}

      <div className="grid cols-3">
        {data.instruments.map((i) => (
          <section key={i.key} className={`card instrument${sel?.type === 'instrument' && sel.key === i.key ? ' selected' : ''}`} data-instrument={i.key}>
            <h2>{i.title}</h2>
            <p className="muted small">{i.blurb}</p>
            <p><strong>{rateText(i)}</strong></p>
            {limitText(i) && <p className="small">{limitText(i)}</p>}
            {!i.available && i.unavailableReason && <p className="small muted">{i.unavailableReason}</p>}
            {i.key === 'interbank'
              ? <Link href="/bank/market" className="btn primary">Открыть рынок</Link>
              : <button type="button" className="btn primary" disabled={!i.available} aria-pressed={sel?.type === 'instrument' && sel.key === i.key} onClick={() => pick(i)}>Выбрать</button>}
            <HelpButton term={HELP_TERM[i.key]} />
          </section>
        ))}
      </div>

      {(instrument || offer) && !flow.done && (
        <section id="raise-form" className="card stack">
          <h2>{`Оформление: ${title}`}</h2>
          {instrument && (
            <>
              <AmountField
                label="Сумма" value={amount} onChange={setAmount} error={blocked}
                hint={instrument.maxAmount ? `Не больше ${formatSum(new Decimal(instrument.maxAmount))}.` : undefined}
              />
              {hasTerm && <TermField min={instrument.termMin!} max={instrument.termMax!} value={term} onChange={setTerm} />}
              {instrument.fxAvailable && (
                <div className="field">
                  <label><input type="checkbox" checked={fx} onChange={(e) => setFx(e.target.checked)} /> Валютный депозит (в долларах)</label>
                  <div className="hint">{`Ставка ${instrument.fxRate ? formatPercent(new Decimal(instrument.fxRate)) : ''} годовых. Курс может измениться — это валютный риск.`}</div>
                </div>
              )}
            </>
          )}
          {offer && <p>{offer.text}</p>}
          {flow.checking && !flow.preview && <p className="muted" role="status">Считаем условия…</p>}
          {offer && blocked && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{blocked}</div>}
          {flow.error && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{flow.error}</div>}
          {flow.notice && <div className="alert warn" role="alert"><span aria-hidden="true">⚠ </span>{flow.notice}</div>}
          {flow.preview?.ok && (
            <PreviewCard
              preview={flow.preview} busy={flow.busy} onConfirm={flow.confirm}
              onCancel={() => { setSel(null); setAmount(''); }}
            />
          )}
        </section>
      )}

      {flow.done && (
        <section className="card stack good" data-testid="done">
          <h2>Готово!</h2>
          <p>{flow.done.headline}</p>
          <div className="row">
            <Link href="/bank/calendar" className="btn primary">Открыть календарь денег</Link>
            <button type="button" className="btn" onClick={() => { flow.reset(); setSel(null); setAmount(''); }}>Привлечь ещё</button>
          </div>
        </section>
      )}
    </div>
  );
}
