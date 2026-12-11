'use client';

import Link from 'next/link';
import Decimal from 'decimal.js';
import { useMemo, useState } from 'react';
import type { LoanOptionsResponse } from '@/lib/api-types';
import { formatPercent, formatSum } from '@/lib/format';
import { billionsToSum } from '@/lib/units';
import { usePreview } from '@/lib/client/usePreview';
import { AmountField } from '@/components/AmountField';
import { HelpButton } from '@/components/HelpButton';
import { PreviewCard } from '@/components/PreviewCard';
import { TermField } from '@/components/TermField';

const sum = (v: string) => formatSum(new Decimal(v));

/** Сколько млрд сумов можно ввести в поле: не больше трёх знаков после запятой, остаток «пылинок» отбрасывается вниз. */
function toBillions(value: string): string {
  const b = new Decimal(value).div(1e9).toDecimalPlaces(3, Decimal.ROUND_DOWN);
  return b.toString().replace('.', ',');
}

function BuyBonds({ bonds, onDone }: { bonds: LoanOptionsResponse['bonds']; onDone: () => void }) {
  const [face, setFace] = useState('');
  const [term, setTerm] = useState(Math.min(Math.max(30, bonds.buyTerms.min), bonds.buyTerms.max));
  const input = useMemo(() => {
    const s = billionsToSum(face);
    return s ? { type: 'bond_buy', termDays: term, face: s } : null;
  }, [face, term]);
  const flow = usePreview(input, { onDone });
  const blocked = flow.preview && !flow.preview.ok ? flow.preview.blockers[0]?.message ?? null : null;

  return (
    <section id="bonds-buy" className="card stack">
      <h2>Купить облигации</h2>
      <p className="muted">Государство берёт у банка деньги в долг и в конце срока возвращает больше. Это надёжный способ заработать на свободных деньгах и запас на случай нехватки денег. <HelpButton term="bonds" label="Что такое облигации?" /></p>
      {bonds.yieldByTerm.length > 0 && (
        <p className="small">
          Доходность в год: {bonds.yieldByTerm.map((y) => `${y.days} дн. — ${formatPercent(new Decimal(y.yield))}`).join(', ')}.
        </p>
      )}
      {flow.done ? (
        <div className="stack good card" data-testid="done">
          <h3>Готово!</h3>
          <p>{flow.done.headline}</p>
          <div className="row">
            <Link href="/bank/calendar" className="btn primary">Открыть календарь денег</Link>
            <button type="button" className="btn" onClick={() => { flow.reset(); setFace(''); }}>Купить ещё</button>
          </div>
        </div>
      ) : (
        <>
          <div data-field="face"><AmountField label="Номинал (сколько государство вернёт в конце срока)" value={face} onChange={setFace} error={blocked} /></div>
          <div data-field="term"><TermField label="Срок облигаций" min={bonds.buyTerms.min} max={bonds.buyTerms.max} value={term} onChange={setTerm} /></div>
          {flow.error && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{flow.error}</div>}
          {flow.notice && <div className="alert warn" role="alert"><span aria-hidden="true">⚠ </span>{flow.notice}</div>}
          {flow.preview?.ok && <PreviewCard preview={flow.preview} busy={flow.busy} onConfirm={flow.confirm} />}
        </>
      )}
    </section>
  );
}

function SellBonds({ bonds, onDone }: { bonds: LoanOptionsResponse['bonds']; onDone: () => void }) {
  const [lotId, setLotId] = useState<string | null>(null);
  const [face, setFace] = useState('');
  const lot = bonds.lots.find((l) => l.id === lotId) ?? null;
  const input = useMemo(() => {
    const s = billionsToSum(face);
    return lot && s ? { type: 'bond_sell', lotId: lot.id, face: s } : null;
  }, [lot, face]);
  const flow = usePreview(input, { onDone });
  const blocked = flow.preview && !flow.preview.ok ? flow.preview.blockers[0]?.message ?? null : null;

  return (
    <section id="bonds-sell" className="card stack">
      <h2>Мои облигации</h2>
      {bonds.lots.length === 0 ? (
        <p className="muted">Облигаций нет. Когда вы их купите, они появятся здесь, и их можно будет продать.</p>
      ) : (
        <>
          <p className="muted">Продажа раньше срока приносит меньше, чем государство заплатит в конце, зато даёт деньги сразу. Свободных облигаций: {sum(bonds.freeFace)}.</p>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th scope="col">Номинал</th><th scope="col">Свободно</th><th scope="col">Погашение</th><th scope="col"><span className="sr-only">Действие</span></th></tr></thead>
              <tbody>
                {bonds.lots.map((l) => (
                  <tr key={l.id} data-lot={l.id}>
                    <td className="num">{sum(l.face)}</td><td className="num">{sum(l.free)}</td><td>{l.maturityLabel}</td>
                    <td><button type="button" className="btn" disabled={new Decimal(l.free).lte(0)} onClick={() => { flow.reset(); setLotId(l.id); setFace(''); }}>Продать</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {flow.done && (
        <div className="stack good card" data-testid="done">
          <h3>Готово!</h3>
          <p>{flow.done.headline}</p>
          <div className="row"><Link href="/bank/calendar" className="btn primary">Открыть календарь денег</Link></div>
        </div>
      )}
      {lot && !flow.done && (
        <div className="stack">
          <h3>{`Продать облигации (погашение ${lot.maturityLabel})`}</h3>
          <div data-field="face">
            <AmountField label="Номинал для продажи" value={face} onChange={setFace} error={blocked} hint={`Свободно: ${sum(lot.free)}.`} />
          </div>
          <div><button type="button" className="btn" onClick={() => setFace(toBillions(lot.free))}>Продать всё свободное</button></div>
          {flow.error && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{flow.error}</div>}
          {flow.notice && <div className="alert warn" role="alert"><span aria-hidden="true">⚠ </span>{flow.notice}</div>}
          {flow.preview?.ok && <PreviewCard preview={flow.preview} busy={flow.busy} onConfirm={flow.confirm} onCancel={() => { setLotId(null); setFace(''); }} />}
        </div>
      )}
    </section>
  );
}

export function BondsPanel({ bonds, onDone }: { bonds: LoanOptionsResponse['bonds']; onDone: () => void }) {
  return (
    <div className="stack">
      <BuyBonds bonds={bonds} onDone={onDone} />
      <SellBonds bonds={bonds} onDone={onDone} />
    </div>
  );
}
