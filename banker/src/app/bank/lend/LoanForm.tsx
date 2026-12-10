'use client';

import Link from 'next/link';
import Decimal from 'decimal.js';
import { useMemo, useState } from 'react';
import type { LoanOptionsResponse, PreviewView } from '@/lib/api-types';
import { formatPercent, formatSum } from '@/lib/format';
import { billionsToSum, percentToRate } from '@/lib/units';
import { usePreview } from '@/lib/client/usePreview';
import { AmountField } from '@/components/AmountField';
import { HelpButton } from '@/components/HelpButton';
import { PreviewCard } from '@/components/PreviewCard';
import { StatusBadge } from '@/components/StatusBadge';
import { TermField } from '@/components/TermField';

const sum = (v: string) => formatSum(new Decimal(v));
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const pctText = (fraction: string) => new Decimal(fraction).times(100).toDecimalPlaces(2).toString().replace('.', ',');

type Field = 'amount' | 'rate' | 'term' | 'collateral' | 'loanType' | 'general';
const FIELD_OF: Record<string, Field> = {
  bad_amount: 'amount', borrower_demand: 'amount', no_cash: 'amount', bad_rate: 'rate', rate_too_high: 'rate',
  bad_term: 'term', collateral_not_allowed: 'collateral', loan_type_not_allowed: 'loanType', bad_loan_type: 'loanType',
};

function Verdict({ loan }: { loan: NonNullable<PreviewView['loan']> }) {
  const status = loan.verdict === 'good' ? 'green' : loan.verdict === 'risky' ? 'yellow' : 'red';
  const word = loan.verdict === 'good' ? 'Выгодно' : loan.verdict === 'risky' ? 'Есть риск' : 'Невыгодно';
  const cls = loan.verdict === 'good' ? 'ok' : loan.verdict === 'risky' ? 'warn' : 'danger';
  return (
    <div className={`alert ${cls} stack`} data-testid="loan-verdict">
      <div><StatusBadge status={status} word={word} /></div>
      <ul className="flows">{loan.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
      <div className="table-wrap">
        <table className="table">
          <caption className="sr-only">Из чего складывается прибыль по кредиту</caption>
          <tbody>
            <tr><th scope="row">Проценты за весь срок</th><td className="num">{sum(loan.expectedIncome)}</td></tr>
            <tr><th scope="row">Комиссия за выдачу</th><td className="num">{sum(loan.fee)}</td></tr>
            <tr><th scope="row">Ожидаемые потери (откладываются в резерв)</th><td className="num">{sum(loan.expectedLoss)}</td></tr>
            <tr><th scope="row">Ожидаемая прибыль</th><td className="num">{sum(loan.netExpected)}</td></tr>
            <tr><th scope="row">Стоимость ваших денег на этот срок</th><td className="num">{sum(loan.fundingCost)}</td></tr>
            <tr><th scope="row">Итог после стоимости денег</th><td className="num">{sum(loan.netAfterFunding)}</td></tr>
          </tbody>
        </table>
      </div>
      <HelpButton term="expected_loss" label="Что такое ожидаемые потери?" />
    </div>
  );
}

/** Форма выдачи кредита: заёмщик → вид → сумма, ставка, срок → обеспечение и график платежей → предпросмотр и подтверждение. */
export function LoanForm({ options, onDone }: { options: LoanOptionsResponse; onDone: () => void }) {
  const [borrowerId, setBorrowerId] = useState<string | null>(null);
  const [loanType, setLoanType] = useState('');
  const [amount, setAmount] = useState('');
  const [ratePct, setRatePct] = useState('');
  const [term, setTerm] = useState(30);
  const [collateral, setCollateral] = useState('none');
  const [mode, setMode] = useState<'interest_day' | 'at_maturity'>('interest_day');

  const borrower = options.borrowers.find((b) => b.id === borrowerId) ?? null;
  const types = borrower ? options.loanTypes.filter((t) => borrower.loanTypes.includes(t.key)) : [];
  const lt = types.find((t) => t.key === loanType) ?? types[0] ?? null;
  const collaterals = borrower && lt ? options.collaterals.filter((c) => lt.collaterals.includes(c.key) && borrower.collaterals.includes(c.key)) : [];
  const maxPct = borrower ? new Decimal(borrower.maxRate).times(100) : null;

  function chooseBorrower(id: string) {
    const b = options.borrowers.find((x) => x.id === id)!;
    const t = options.loanTypes.find((x) => b.loanTypes.includes(x.key))!;
    const allowed = options.collaterals.filter((c) => t.collaterals.includes(c.key) && b.collaterals.includes(c.key));
    setBorrowerId(id);
    setLoanType(t.key);
    setRatePct(pctText(b.maxRate));
    setTerm(clamp(30, 1, t.maxDays));
    setCollateral(allowed.some((c) => c.key === 'none') ? 'none' : allowed[0]?.key ?? 'none');
  }
  function chooseType(key: string) {
    const t = options.loanTypes.find((x) => x.key === key)!;
    const allowed = options.collaterals.filter((c) => t.collaterals.includes(c.key) && borrower!.collaterals.includes(c.key));
    setLoanType(key);
    setTerm((n) => clamp(n, 1, t.maxDays));
    if (!allowed.some((c) => c.key === collateral)) setCollateral(allowed[0]?.key ?? 'none');
  }

  const input = useMemo<Record<string, unknown> | null>(() => {
    const sumValue = billionsToSum(amount);
    const rate = percentToRate(ratePct);
    if (!borrower || !lt || !sumValue || !rate) return null;
    return { type: 'loan', loanType: lt.key, borrowerId: borrower.id, amount: sumValue, rate, termDays: term, collateral, paymentMode: mode };
  }, [borrower, lt, amount, ratePct, term, collateral, mode]);

  const flow = usePreview(input, { onDone });
  const blocker = flow.preview && !flow.preview.ok ? flow.preview.blockers[0] ?? null : null;
  const blockedField: Field | null = blocker ? FIELD_OF[blocker.code] ?? 'general' : null;
  const errorFor = (f: Field) => (blockedField === f ? blocker!.message : null);
  const rateLocalError = ratePct.trim() !== '' && !percentToRate(ratePct) ? 'Введите ставку числом, например 22,5.' : null;

  return (
    <div className="stack">
      <div className="card soft">
        <div>{`Деньги на счёте: ${sum(options.cash)}.`}</div>
        <div>
          {options.fundingRate
            ? `Стоимость ваших денег — в среднем ${formatPercent(new Decimal(options.fundingRate))} годовых: кредит выгоден, только если приносит заметно больше. `
            : 'Своих привлечённых денег у банка нет, поэтому «стоимость денег» нулевая. '}
          <HelpButton term="rating" label="Что такое рейтинг?" />
        </div>
      </div>

      <fieldset className="stack borrowers">
        <legend><h2>1. Кому выдать кредит</h2></legend>
        {options.borrowers.map((b) => (
          <label key={b.id} data-borrower={b.id} className={`borrower${b.id === borrowerId ? ' selected' : ''}`}>
            <input type="radio" name="borrower" value={b.id} checked={b.id === borrowerId} onChange={() => chooseBorrower(b.id)} />
            <span className="borrower-main">
              <strong>{b.name}</strong> <span className="muted small">{b.sector}</span>
              <span className="small">
                {`Рейтинг ${b.rating} — ${b.ratingWord}`} · {`ставка до ${formatPercent(new Decimal(b.maxRate))}`} · {`спрос ещё ${sum(b.demandLeft)}`}
              </span>
              <span className="small" data-testid="limit-room">
                {new Decimal(b.exposure).gt(0) ? `Уже выдано вами: ${sum(b.exposure)} · ` : 'Вы ему ещё не выдавали · '}
                {new Decimal(b.limitRoom).isZero()
                  ? <span className="badge red">лимит исчерпан: больше выдавать нельзя без штрафа</span>
                  : <span className={`badge ${new Decimal(b.exposure).gt(0) && new Decimal(b.limitRoom).lt(new Decimal(b.exposure).div(3)) ? 'yellow' : 'green'}`}>{`до лимита ещё ${sum(b.limitRoom)}`}</span>}
              </span>
            </span>
          </label>
        ))}
      </fieldset>

      {borrower && lt && !flow.done && (
        <section id="loan-form" className="card stack">
          <h2>{`2. Условия кредита: ${borrower.name}`}</h2>

          <div className="field" data-field="loanType">
            <label htmlFor="loan-type">Вид кредита</label>
            <select id="loan-type" name="loanType" value={lt.key} onChange={(e) => chooseType(e.target.value)}>
              {types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </select>
            {errorFor('loanType') && <div className="error" role="alert">{errorFor('loanType')}</div>}
          </div>

          <div data-field="amount">
            <AmountField label="Сумма кредита" value={amount} onChange={setAmount} error={errorFor('amount')} hint={`Заёмщик готов взять ещё до ${sum(borrower.demandLeft)}.`} />
          </div>

          <div className="field" data-field="rate">
            <label htmlFor="loan-rate">Ставка, % годовых</label>
            <input
              id="loan-rate" name="rate" type="text" inputMode="decimal" autoComplete="off" value={ratePct}
              aria-invalid={rateLocalError || errorFor('rate') ? 'true' : undefined} onChange={(e) => setRatePct(e.target.value)}
            />
            <input
              type="range" name="rate-slider" aria-label="Ставка: ползунок" min={1} max={maxPct!.toNumber()} step={0.1}
              value={Math.min(maxPct!.toNumber(), Math.max(1, Number(ratePct.replace(',', '.')) || 1))}
              onChange={(e) => setRatePct(String(Number(e.target.value)).replace('.', ','))}
            />
            <div className="hint">{`Заёмщик не согласится платить больше ${formatPercent(new Decimal(borrower.maxRate))} — это рыночная ставка для него.`}</div>
            {(rateLocalError || errorFor('rate')) && <div className="error" role="alert">{rateLocalError ?? errorFor('rate')}</div>}
          </div>

          <div data-field="term">
            <TermField label="Срок кредита" min={1} max={lt.maxDays} value={term} onChange={setTerm} />
            {errorFor('term') && <div className="error" role="alert">{errorFor('term')}</div>}
          </div>

          <fieldset className="field" data-field="collateral">
            <legend>Обеспечение (залог)</legend>
            {collaterals.map((c) => (
              <label key={c.key} className="choice">
                <input type="radio" name="collateral" value={c.key} checked={collateral === c.key} onChange={() => setCollateral(c.key)} />
                <span><strong>{c.label}</strong><span className="hint">{c.hint}</span></span>
              </label>
            ))}
            {errorFor('collateral') && <div className="error" role="alert">{errorFor('collateral')}</div>}
            <HelpButton term="collateral" />
          </fieldset>

          <fieldset className="field" data-field="paymentMode">
            <legend>Как заёмщик платит проценты</legend>
            <label className="choice">
              <input type="radio" name="paymentMode" value="interest_day" checked={mode === 'interest_day'} onChange={() => setMode('interest_day')} />
              <span><strong>Каждый месяц</strong><span className="hint">Проценты приходят раз в месяц в день выплаты процентов, основная сумма — в конце срока.</span></span>
            </label>
            <label className="choice">
              <input type="radio" name="paymentMode" value="at_maturity" checked={mode === 'at_maturity'} onChange={() => setMode('at_maturity')} />
              <span><strong>Всё в конце срока</strong><span className="hint">Деньги и проценты приходят одним платежом в последний день.</span></span>
            </label>
            <HelpButton term="interest_day" />
          </fieldset>

          {flow.checking && !flow.preview && <p className="muted" role="status">Считаем условия…</p>}
          {flow.error && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{flow.error}</div>}
          {blocker && blockedField === 'general' && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{blocker.message}</div>}
          {flow.notice && <div className="alert warn" role="alert"><span aria-hidden="true">⚠ </span>{flow.notice}</div>}
          {flow.preview?.ok && (
            <PreviewCard preview={flow.preview} busy={flow.busy} onConfirm={flow.confirm} confirmLabel="Подтвердить">
              {flow.preview.loan && <Verdict loan={flow.preview.loan} />}
            </PreviewCard>
          )}
        </section>
      )}

      {flow.done && (
        <section className="card stack good" data-testid="done">
          <h2>Готово!</h2>
          <p>{flow.done.headline}</p>
          <div className="row">
            <Link href="/bank/calendar" className="btn primary">Открыть календарь денег</Link>
            <button type="button" className="btn" onClick={() => { flow.reset(); setBorrowerId(null); setAmount(''); }}>Выдать ещё</button>
          </div>
        </section>
      )}
    </div>
  );
}
