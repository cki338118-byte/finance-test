import { BN, D, ZERO } from './money';
import { buyBond, maxBorrowerRate, openLoan } from './assets';
import { defaultConfig } from './config';
import { openLiability } from './deals';
import { ACCOUNT_KIND, balanceOf, createBank, postEntry } from './ledger';
import { baseRate } from './pricing';
import type { AccountCode, BankState, Borrower, GameContext, Rating } from './types';

type Spec = [id: string, name: string, sector: string, rating: Rating, kind: 'company' | 'retail_consumer' | 'mortgage' | 'small_business'];

const CATALOG: Spec[] = [
  ['b01', 'Агро-Юг', 'сельское хозяйство', 'A', 'company'],
  ['b02', 'ЭнергоСервис', 'энергетика', 'A', 'company'],
  ['b03', 'Ипотечные заёмщики', 'население', 'A', 'mortgage'],
  ['b04', 'МедТех', 'здравоохранение', 'A', 'company'],
  ['b05', 'СтройИнвест', 'строительство', 'B', 'company'],
  ['b06', 'ТекстильПлюс', 'лёгкая промышленность', 'B', 'company'],
  ['b07', 'ПищеПром', 'пищевая промышленность', 'B', 'company'],
  ['b08', 'ИТ-Парк', 'информационные технологии', 'B', 'company'],
  ['b09', 'Мебель-Центр', 'торговля', 'B', 'company'],
  ['b10', 'Торговый дом «Восток»', 'торговля', 'B', 'company'],
  ['b11', 'Зарплатные клиенты', 'население', 'B', 'retail_consumer'],
  ['b12', 'Сеть кафе «Гастро»', 'малый бизнес', 'B', 'small_business'],
  ['b13', 'АвтоСервис Групп', 'транспорт', 'C', 'company'],
  ['b14', 'Горная компания «Север»', 'добыча', 'C', 'company'],
  ['b15', 'Отель «Самарканд»', 'туризм', 'C', 'company'],
  ['b16', 'Фермеры Ферганы', 'малый бизнес', 'C', 'small_business'],
  ['b17', 'Клиенты с высокой долговой нагрузкой', 'население', 'C', 'retail_consumer'],
  ['b18', 'Рискстрой', 'строительство', 'D', 'company'],
  ['b19', 'Стартап-Фабрика', 'информационные технологии', 'D', 'company'],
  ['b20', 'Импорт-Экспорт Плюс', 'торговля', 'D', 'company'],
];

const DEMAND: Record<Rating, number> = { A: 600, B: 450, C: 300, D: 200 };
const COMPANY_COLLATERAL: Record<Rating, string[]> = {
  A: ['none', 'guarantee', 'cash'], B: ['none', 'equipment', 'real_estate', 'guarantee'],
  C: ['none', 'equipment', 'real_estate'], D: ['none', 'real_estate'],
};

/** Каталог вымышленных заёмщиков — общий для всех банков игры. */
export function defaultBorrowers(): Borrower[] {
  const cfg = defaultConfig();
  return CATALOG.map(([id, name, sector, rating, kind]) => ({
    id, name, sector, rating,
    demandLimit: BN(DEMAND[rating]),
    maxRateBase: cfg.maxRateByRating[rating],
    loanTypes: kind === 'company' ? ['corporate', 'investment'] : kind === 'mortgage' ? ['mortgage'] : kind === 'retail_consumer' ? ['consumer'] : ['small_business'],
    collaterals: kind === 'company' ? COMPANY_COLLATERAL[rating]
      : kind === 'mortgage' ? ['real_estate']
        : kind === 'retail_consumer' ? ['none', 'guarantee', 'cash'] : ['none', 'equipment', 'guarantee'],
  }));
}


const RETAIL_TERMS = [10, 14, 19, 27, 36, 45, 58];
const CORP_TERMS = [8, 12, 17, 24, 40, 55];
const LOAN_TERMS = [12, 16, 21, 26, 30, 36, 45, 60, 28, 19, 33, 40, 23, 55, 14, 38, 27, 50];
const PREFERRED: Record<Rating, string[]> = { A: ['none'], B: ['none'], C: ['equipment'], D: ['real_estate'] };

/**
 * Стартовый банк: капитал около 150 млрд, около 850 млрд активов. Создаётся теми же функциями проводок и сделок,
 * что и обычные операции, поэтому баланс и календарь настоящие. Прибыль в начале игры равна нулю.
 * Вызывать в день 1 до начала игры; `variant` (0…4) меняет сроки сделок, чтобы у банков были разные календари.
 */
export function createInitialBank(ctx: GameContext, p: { id: string; name: string; variant?: number }): BankState {
  const v = p.variant ?? 0;
  const s = 2 * v;
  const cfg = ctx.config;
  const bank = createBank(ctx, p.id, p.name);

  postEntry(bank, {
    day: ctx.day, kind: 'setup_capital', memo: 'Уставный капитал',
    lines: [{ account: 'CASH', amount: BN(150) }, { account: 'CAPITAL_PAID', amount: BN(-150) }],
  }, ctx);

  openLiability(bank, ctx, { kind: 'current_account', amount: BN(150), rate: baseRate('current_account', null, false, cfg), termDays: null });
  for (const t of RETAIL_TERMS) {
    const term = t + s;
    openLiability(bank, ctx, { kind: 'deposit_retail', amount: BN(40), rate: baseRate('deposit_retail', term, false, cfg), termDays: term });
  }
  for (const t of CORP_TERMS) {
    const term = t + s;
    openLiability(bank, ctx, { kind: 'deposit_corp', amount: BN(45), rate: baseRate('deposit_corp', term, false, cfg), termDays: term });
  }

  buyBond(bank, ctx, BN(80), 45 + s);
  buyBond(bank, ctx, BN(70), 80 + s);

  const catalog = ctx.borrowers;
  for (let i = 0; i < 18; i++) {
    const br = catalog[(i + 3 * v) % catalog.length];
    const loanType = br.loanTypes[0];
    const lt = cfg.loanTypes[loanType];
    const allowed = lt.collaterals.filter((c) => br.collaterals.includes(c));
    const collateral = PREFERRED[br.rating].find((c) => allowed.includes(c)) ?? allowed[0];
    const term = Math.min(LOAN_TERMS[i] + s, lt.maxDays);
    openLoan(bank, ctx, {
      borrowerId: br.id, loanType, amount: BN(30), rate: maxBorrowerRate(br, ctx).minus(D('0.02')), termDays: term,
      collateral, paymentMode: i % 2 === 0 ? 'interest_day' : 'at_maturity', rating: br.rating,
    });
  }

  // Стартовые сделки — не «привлечено сегодня»: они не должны съедать дневные лимиты привлечения первого дня игры.
  for (const d of bank.deals) d.meta.opening = true;

  // Открывающие остатки: доходы и расходы, возникшие при создании сделок (комиссии, резервы), уходят в нераспределённую прибыль,
  // чтобы прибыль в начале игры была нулевой.
  let net = ZERO;
  const lines: { account: AccountCode; amount: ReturnType<typeof D> }[] = [];
  for (const account of Object.keys(ACCOUNT_KIND) as AccountCode[]) {
    const kind = ACCOUNT_KIND[account];
    if (kind !== 'income' && kind !== 'expense') continue;
    const b = balanceOf(bank, account);
    if (b.isZero()) continue;
    lines.push({ account, amount: kind === 'income' ? b : b.neg() });
    net = net.plus(kind === 'income' ? b : b.neg());
  }
  lines.push({ account: 'RETAINED', amount: net.neg() });
  postEntry(bank, { day: ctx.day, kind: 'setup_close', memo: 'Открывающие остатки', lines }, ctx);
  return bank;
}
