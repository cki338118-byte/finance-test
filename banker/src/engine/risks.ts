import type Decimal from 'decimal.js';
import { formatPercent, formatSum } from '../lib/format';
import { bondPrice, govYield } from './assets';
import { findGaps, forecastCash, gapMessage } from './calendar';
import { capitalOf, computeNorms } from './norms';
import { ZERO, round2 } from './money';
import type { BankState, Day, GameContext } from './types';

export interface RiskAssessment {
  key: 'liquidity' | 'credit' | 'interest' | 'fx' | 'concentration';
  title: string; level: 'low' | 'medium' | 'high';
  /** Возможный ущерб в деньгах. */
  damage: Decimal; damagePctOfCapital: Decimal | null;
  /** Причина простыми словами. */
  cause: string;
  /** Что можно сделать: подпись кнопки и ключ экрана/операции. */
  solutions: { label: string; action: string }[];
}

type Level = RiskAssessment['level'];

function levelByLoss(damage: Decimal, capital: Decimal, ctx: GameContext): { level: Level; pct: Decimal | null } {
  if (damage.lte(0)) return { level: 'low', pct: capital.gt(0) ? ZERO : null };
  if (capital.lte(0)) return { level: 'high', pct: null };
  const pct = damage.div(capital);
  const t = ctx.config.riskThresholds;
  return { level: pct.gte(t.lossHigh) ? 'high' : pct.gte(t.lossMedium) ? 'medium' : 'low', pct };
}

const pctText = (p: Decimal | null) => (p === null ? '' : ` — это ${formatPercent(p, 0)} капитала`);

/** Пять рисков банка: уровень, возможный ущерб в деньгах, причина простыми словами и способы решения. */
export function assessRisks(bank: BankState, ctx: GameContext): RiskAssessment[] {
  const cfg = ctx.config;
  const capital = capitalOf(bank);
  const loans = bank.deals.filter((d) => d.kind === 'loan' && d.status === 'active');
  const totalLoans = loans.reduce((s, d) => s.plus(d.principal), ZERO);
  const nameOf = (id: string) => ctx.borrowers.find((b) => b.id === id)?.name ?? id;

  // по заёмщикам: сумма долга и потеря при его дефолте сверх уже созданного резерва
  const byBorrower = new Map<string, { exposure: Decimal; loss: Decimal; rating: string }>();
  for (const d of loans) {
    const id = d.counterpartyId ?? '?';
    const lgd = cfg.lgd[(d.meta.collateral as string) ?? 'none'] ?? cfg.lgd.none;
    const prov = (d.meta.provision as Decimal | undefined) ?? ZERO;
    const cur = byBorrower.get(id) ?? { exposure: ZERO, loss: ZERO, rating: (d.meta.rating as string) ?? 'B' };
    cur.exposure = cur.exposure.plus(d.principal);
    cur.loss = cur.loss.plus(d.principal.times(lgd)).minus(prov);
    byBorrower.set(id, cur);
  }
  const borrowers = [...byBorrower.entries()].sort((a, b) => b[1].exposure.comparedTo(a[1].exposure));

  // 1. Ликвидность
  const horizon: Day = ctx.day + 29;
  const gaps = findGaps(forecastCash(bank, ctx, ctx.day, horizon));
  const lcr = computeNorms(bank, ctx).find((n) => n.key === 'lcr')!;
  const worstGap = gaps.reduce<Decimal>((m, g) => (g.maxShortfall.gt(m) ? g.maxShortfall : m), ZERO);
  const liqDamage = round2(worstGap.times(cfg.rates.emergencyFine.plus(cfg.rates.emergencyRate.times(7).div(365))));
  const liquidity: RiskAssessment = {
    key: 'liquidity', title: 'Хватит ли денег для ближайших выплат',
    level: gaps.length ? 'high' : !lcr.ok ? 'medium' : 'low', damage: liqDamage,
    damagePctOfCapital: capital.gt(0) ? liqDamage.div(capital) : null,
    cause: gaps.length ? gapMessage(gaps[0], ctx)
      : !lcr.ok ? lcr.message : 'Денег достаточно для всех платежей на ближайшие 30 дней.',
    solutions: gaps.length || !lcr.ok
      ? [
        { label: 'Привлечь межбанковский кредит', action: 'market' },
        { label: 'Провести РЕПО под облигации', action: 'repo' },
        { label: 'Продать облигации', action: 'sell_bonds' },
        { label: 'Открыть календарь денег', action: 'calendar' },
      ]
      : [{ label: 'Открыть календарь денег', action: 'calendar' }],
  };

  // 2. Кредитный риск: самый опасный заёмщик
  const worst = [...byBorrower.entries()].sort((a, b) => b[1].loss.comparedTo(a[1].loss))[0];
  const credDamage = worst && worst[1].loss.gt(0) ? worst[1].loss : ZERO;
  const cred = levelByLoss(credDamage, capital, ctx);
  const credit: RiskAssessment = {
    key: 'credit', title: 'Вернут ли заёмщики деньги',
    level: cred.level, damage: credDamage, damagePctOfCapital: cred.pct,
    cause: worst && credDamage.gt(0)
      ? `Самый опасный заёмщик — «${nameOf(worst[0])}» (рейтинг ${worst[1].rating}). Если он не вернёт кредит, банк потеряет до ${formatSum(credDamage)}${pctText(cred.pct)}.`
      : 'Выданные кредиты обеспечены резервами и надёжными заёмщиками — крупных потерь не ожидается.',
    solutions: [
      { label: 'Выдавать кредиты заёмщикам с рейтингом A–B', action: 'lend' },
      { label: 'Требовать залог при выдаче кредитов', action: 'lend' },
      { label: 'Увеличить капитал акционерами', action: 'raise_capital' },
    ],
  };

  // 3. Процентный риск: ставки +2 п.п. — облигации дешевеют, короткие обязательства рефинансируются дороже
  const shock = cfg.riskThresholds.interestShock;
  let bondLoss = ZERO;
  for (const lot of bank.deals.filter((d) => d.kind === 'bond_holding' && d.status === 'active')) {
    const rem = Math.max((lot.maturityDay as Day) - ctx.day, 0);
    bondLoss = bondLoss.plus(lot.carrying.minus(bondPrice(lot.principal, govYield(ctx, rem).plus(shock), rem)));
  }
  const soon = (d: { maturityDay: Day | null }) => d.maturityDay !== null && d.maturityDay <= ctx.day + 29;
  const maturingLiab = bank.deals.filter((d) => d.side === 'liability' && d.status === 'active' && soon(d)).reduce((s, d) => s.plus(d.principal), ZERO);
  const maturingAssets = bank.deals.filter((d) => d.side === 'asset' && d.status === 'active' && soon(d)).reduce((s, d) => s.plus(d.principal), ZERO);
  const refiGap = maturingLiab.minus(maturingAssets).gt(0) ? maturingLiab.minus(maturingAssets) : ZERO;
  const refiCost = round2(refiGap.times(shock).times(30).div(365));
  const intDamage = bondLoss.plus(refiCost);
  const inter = levelByLoss(intDamage, capital, ctx);
  const interest: RiskAssessment = {
    key: 'interest', title: 'Что будет, если ставки вырастут',
    level: inter.level, damage: intDamage, damagePctOfCapital: inter.pct,
    cause: intDamage.gt(0)
      ? `Если ставки вырастут на ${formatPercent(shock, 0)}, облигации подешевеют на ${formatSum(bondLoss)}, а обновление коротких обязательств обойдётся на ${formatSum(refiCost)} дороже.`
      : 'Рост ставок почти не отразится на банке: облигаций мало, обязательства и активы заканчиваются примерно в одно время.',
    solutions: [
      { label: 'Привлекать деньги на срок, равный сроку кредитов', action: 'raise' },
      { label: 'Держать меньше облигаций с длинным сроком', action: 'sell_bonds' },
    ],
  };

  // 4. Валютный риск: открытая позиция × шок курса
  const fxAssets = bank.deals.filter((d) => d.side === 'asset' && d.status === 'active' && d.fxUsd).reduce((s, d) => s.plus(d.fxUsd!.times(ctx.fxRate)), ZERO);
  const fxLiab = bank.deals.filter((d) => d.side === 'liability' && d.status === 'active' && d.fxUsd).reduce((s, d) => s.plus(d.fxUsd!.times(ctx.fxRate)), ZERO);
  const position = fxAssets.minus(fxLiab).abs();
  const fxDamage = round2(position.times(cfg.riskThresholds.fxShock));
  const fx = levelByLoss(fxDamage, capital, ctx);
  const fxRisk: RiskAssessment = {
    key: 'fx', title: 'Что будет, если изменится курс доллара',
    level: fx.level, damage: fxDamage, damagePctOfCapital: fx.pct,
    cause: position.gt(0)
      ? `Валютных активов и обязательств у банка не поровну: открытая позиция ${formatSum(position)}. Если курс изменится на ${formatPercent(cfg.riskThresholds.fxShock, 0)}, банк потеряет до ${formatSum(fxDamage)}${pctText(fx.pct)}.`
      : 'Валютных активов и обязательств поровну (или их нет) — курс доллара банку не страшен.',
    solutions: position.gt(0)
      ? [{ label: 'Уравнять валютные депозиты и валютные кредиты', action: 'raise' }]
      : [{ label: 'Всё в порядке', action: 'none' }],
  };

  // 5. Концентрация: доля трёх крупнейших заёмщиков
  const top3 = borrowers.slice(0, 3);
  const top3Sum = top3.reduce((s, [, v]) => s.plus(v.exposure), ZERO);
  const share = totalLoans.gt(0) ? top3Sum.div(totalLoans) : ZERO;
  const biggest = borrowers[0];
  const concDamage = biggest && biggest[1].loss.gt(0) ? biggest[1].loss : ZERO;
  const t = cfg.riskThresholds;
  const large = computeNorms(bank, ctx).find((n) => n.key === 'large_exposure')!;
  const concLevel: Level = share.gte(t.concentrationHigh) || !large.ok ? 'high' : share.gte(t.concentrationMedium) ? 'medium' : 'low';
  const concentration: RiskAssessment = {
    key: 'concentration', title: 'Не слишком ли много кредитов одному клиенту',
    level: concLevel, damage: concDamage, damagePctOfCapital: capital.gt(0) ? concDamage.div(capital) : null,
    cause: top3.length
      ? `${formatPercent(share, 0)} выданных кредитов приходится на ${top3.length} ${top3.length === 1 ? 'компанию' : top3.length < 5 ? 'компании' : 'компаний'}. `
        + `Если одна из них обанкротится, банк потеряет до ${formatSum(concDamage)}${capital.gt(0) ? ` — это ${formatPercent(concDamage.div(capital), 0)} капитала` : ''}.`
      : 'Кредитов пока нет, поэтому и перекоса нет.',
    solutions: [
      { label: 'Выдавать кредиты разным заёмщикам', action: 'lend' },
      { label: 'Требовать залог по самым крупным кредитам', action: 'lend' },
    ],
  };
  return [liquidity, credit, interest, fxRisk, concentration];
}

