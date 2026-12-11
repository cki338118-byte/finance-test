import Link from 'next/link';
import { GLOSSARY } from '@/lib/glossary';

const GROUPS: { title: string; keys: string[] }[] = [
  { title: 'Показатели на главной', keys: ['total_cash', 'free_cash', 'equity', 'deposits', 'loans', 'month_profit', 'total_profit', 'upcoming', 'violations'] },
  { title: 'Нормативы регулятора', keys: ['reserve', 'car', 'lcr', 'nsfr', 'hqla', 'large_exposure'] },
  { title: 'Риски', keys: ['liquidity', 'credit', 'interest', 'fx', 'concentration'] },
  { title: 'Прибыльность', keys: ['roa', 'roe', 'nim', 'accrued', 'expected_loss', 'interest_day'] },
  { title: 'Операции и термины', keys: ['rating', 'collateral', 'reserve_required', 'repo', 'interbank', 'bonds', 'extension'] },
];

/** «Справка»: все пояснения «Что это значит?» одним списком и ссылка на формулы. */
export default function HelpPage() {
  return (
    <div className="stack">
      <h1>Справка</h1>
      <p>Здесь собраны все пояснения к цифрам и терминам. Формулы и список упрощений — на странице <Link href="/rules">Как это считается</Link>.</p>
      {GROUPS.map((g) => (
        <section key={g.title} className="card stack">
          <h2>{g.title}</h2>
          <dl className="glossary">
            {g.keys.map((k) => (
              <div key={k}>
                <dt>{GLOSSARY[k].title}</dt>
                <dd>{GLOSSARY[k].text}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
