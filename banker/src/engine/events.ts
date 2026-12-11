import type Decimal from 'decimal.js';
import { dayLabel, formatPercent, formatSum } from '../lib/format';
import { defaultLoan, expectedLoss, markBonds, prepayLoan } from './assets';
import { cancelDealFlows, PRINCIPAL_ACCOUNT, splitDeal, unpaidInterest } from './deals';
import { coverShortfall } from './emergency';
import { postEntry, touchDeal } from './ledger';
import { D, ZERO, round2 } from './money';
import { computeNorms, penaltyFor } from './norms';
import { rand01 } from './rng';
import type { BankState, Deal, GameContext, NewsItem, Offer, Rating, Violation } from './types';

export type GameEvent =
  | { type: 'mass_withdrawal'; share: Decimal; bankIds: string[] }
  | { type: 'borrower_default'; borrowerId: string }
  | { type: 'crisis'; severity: 1 | 2 | 3 }
  | { type: 'rate_hike'; deltaRate: Decimal }
  | { type: 'fx_change'; newRate: Decimal }
  | { type: 'big_depositor'; bankId: string; amount: Decimal; termDays: number; rate: Decimal; expiresDay: number }
  | { type: 'early_repayment'; borrowerId: string; bankIds?: string[] }
  | { type: 'inspection'; bankIds: string[] };

const DEPOSIT_KINDS = ['deposit_retail', 'deposit_corp', 'current_account'];
const DOWNGRADE: Record<Rating, Rating> = { A: 'B', B: 'C', C: 'D', D: 'D' };

/** Автоматическая внеплановая проверка: нужно достаточно нарушений и «не повезло» по детерминированному ГСЧ. */
export function autoInspection(bank: BankState, ctx: GameContext): boolean {
  const cfg = ctx.config.inspection;
  const violated = computeNorms(bank, ctx).filter((n) => !n.ok).length;
  if (violated < cfg.minViolations) return false;
  return rand01(ctx.seed, ctx.day, `inspect:${bank.id}`) < cfg.autoProbability.toNumber(); // float-ok: вероятность, не деньги
}

/**
 * Применяет событие администратора к банкам. Возвращает новости (все они уже поставлены в очередь `pending`
 * соответствующих банков; общие — в очередь первого банка) и обновлённый контекст игры (рынок, курс, заёмщики).
 */
export function applyEvent(banks: BankState[], ctx: GameContext, ev: GameEvent): { news: NewsItem[]; ctx: GameContext } {
  const news: NewsItem[] = [];
  let next: GameContext = { ...ctx, market: { ...ctx.market }, borrowers: ctx.borrowers.map((b) => ({ ...b })) };
  const active = banks.filter((b) => b.status === 'active');
  const nameOf = (id: string) => ctx.borrowers.find((b) => b.id === id)?.name ?? id;
  const say = (bank: BankState | null, kind: string, text: string) => {
    const item: NewsItem = { gameId: ctx.gameId, bankId: bank ? bank.id : null, day: ctx.day, kind, text };
    news.push(item);
    const holder = bank ?? banks[0];
    if (holder) holder.pending.newsNew.push(item);
  };

  switch (ev.type) {
    case 'mass_withdrawal': {
      for (const bank of active.filter((b) => ev.bankIds.includes(b.id))) {
        let total = ZERO;
        // страхование вкладов (параметр игры): вклады населения застрахованы и из банка не уходят
        const run = (d: Deal) => d.status === 'active' && DEPOSIT_KINDS.includes(d.kind) && !(ctx.options.depositInsurance && d.kind === 'deposit_retail');
        const insured = ctx.options.depositInsurance && bank.deals.some((d) => d.status === 'active' && d.kind === 'deposit_retail');
        for (const deal of bank.deals.filter(run)) {
          const take = round2(deal.principal.times(ev.share));
          if (take.lte(0)) continue;
          const part = take.gte(deal.principal) ? deal : splitDeal(bank, ctx, deal, take);
          const unpaid = unpaidInterest(part);
          postEntry(bank, {
            day: ctx.day, kind: 'mass_withdrawal', memo: 'Клиенты забрали вклады', dealId: part.id,
            lines: [
              { account: PRINCIPAL_ACCOUNT[part.kind], amount: part.principal },
              { account: 'ACCRUED_PAYABLE', amount: unpaid },
              { account: 'CASH', amount: part.principal.plus(unpaid).neg() },
            ],
          }, ctx);
          part.paid = part.paid.plus(unpaid);
          part.status = 'repaid';
          cancelDealFlows(bank, part);
          touchDeal(bank, part);
          total = total.plus(part.principal).plus(unpaid);
        }
        if (total.gt(0)) {
          const cover = coverShortfall(bank, ctx, ZERO, true);
          say(bank, 'mass_withdrawal',
            `Массовое снятие вкладов: клиенты забрали ${formatSum(total)} (${formatPercent(ev.share, 0)} вкладов).`
            + (insured ? ' Вклады населения застрахованы, поэтому население деньги не забирало.' : '')
            + (cover.drawn.gt(0) ? ` Своих денег не хватило, банк получил аварийный кредит регулятора на ${formatSum(cover.drawn)}.` : ''));
        }
      }
      say(null, 'event', 'В экономике началось массовое снятие вкладов: клиенты забирают деньги из банков.');
      break;
    }

    case 'borrower_default': {
      for (const bank of active) {
        let principal = ZERO;
        let lost = ZERO;
        let recovered = ZERO;
        for (const deal of bank.deals.filter((d) => d.kind === 'loan' && d.status === 'active' && d.counterpartyId === ev.borrowerId)) {
          principal = principal.plus(deal.principal);
          const r = defaultLoan(bank, next, deal);
          lost = lost.plus(r.lost);
          recovered = recovered.plus(r.recovered);
        }
        if (principal.gt(0)) {
          say(bank, 'borrower_default',
            `Заёмщик «${nameOf(ev.borrowerId)}» объявил дефолт. Из ${formatSum(principal)} кредита банк вернул ${formatSum(recovered)} (за счёт залога), потеряно ${formatSum(lost)}.`);
        }
      }
      next.borrowers = next.borrowers.map((b) => (b.id === ev.borrowerId ? { ...b, demandLimit: ZERO } : b));
      say(null, 'event', `Предприятие «${nameOf(ev.borrowerId)}» обанкротилось и перестало платить по кредитам.`);
      break;
    }

    case 'rate_hike': {
      next.market.baseShift = next.market.baseShift.plus(ev.deltaRate);
      for (const bank of active) {
        const delta = markBonds(bank, next, ctx.day - 1);
        say(bank, 'rate_hike',
          `Ставки в экономике выросли на ${formatPercent(ev.deltaRate)} годовых.`
          + (delta.lt(0) ? ` Облигации банка подешевели на ${formatSum(delta.neg())}.` : '') + ' Новые привлечённые деньги станут дороже.');
      }
      say(null, 'event', `Центральный банк повысил ставки на ${formatPercent(ev.deltaRate)} годовых.`);
      break;
    }

    case 'crisis': {
      next.market.baseShift = next.market.baseShift.plus(D('0.01').times(ev.severity));
      next.market.crisis = true;
      const factor = D(1).minus(D('0.2').times(ev.severity));
      next.market.depositCapacityFactor = factor.lt('0.1') ? D('0.1') : factor;
      const changed = new Map<string, Rating>();
      next.borrowers = next.borrowers.map((b) => {
        const hit = rand01(ctx.seed, ctx.day, `crisis:${b.id}`) < 0.25 * ev.severity; // float-ok: вероятность, не деньги
        if (!hit || b.rating === 'D') return b;
        const rating = DOWNGRADE[b.rating];
        changed.set(b.id, rating);
        return { ...b, rating, maxRateBase: ctx.config.maxRateByRating[rating] };
      });
      for (const bank of active) {
        let extra = ZERO;
        for (const deal of bank.deals.filter((d) => d.kind === 'loan' && d.status === 'active' && changed.has(d.counterpartyId ?? ''))) {
          const rating = changed.get(deal.counterpartyId as string)!;
          const term = (deal.maturityDay as number) - deal.startDay + 1;
          const newProv = expectedLoss(deal.principal, term, rating, (deal.meta.collateral as string) ?? 'none', ctx.config);
          const diff = newProv.minus((deal.meta.provision as Decimal | undefined) ?? ZERO);
          if (diff.gt(0)) {
            postEntry(bank, {
              day: ctx.day, kind: 'provision_crisis', memo: 'Дополнительный резерв из-за кризиса', dealId: deal.id,
              lines: [{ account: 'EXP_CREDIT_LOSS', amount: diff }, { account: 'LOAN_LOSS_RESERVE', amount: diff.neg() }],
            }, ctx);
            extra = extra.plus(diff);
          }
          deal.meta.provision = newProv;
          deal.meta.rating = rating;
          touchDeal(bank, deal);
        }
        markBonds(bank, next, ctx.day - 1);
        say(bank, 'crisis',
          `Экономический кризис: ставки выросли, привлекать вклады стало труднее.`
          + (extra.gt(0) ? ` У части заёмщиков ухудшился рейтинг — банк создал дополнительный резерв ${formatSum(extra)}.` : ''));
      }
      say(null, 'event', `Начался экономический кризис: у ${changed.size} заёмщиков ухудшился рейтинг, ставки выросли, привлекать вклады стало труднее.`);
      break;
    }

    case 'fx_change': {
      for (const bank of active) {
        let result = ZERO;
        for (const deal of bank.deals.filter((d) => d.status === 'active' && d.fxUsd && d.kind !== 'bond_holding')) {
          const newP = round2(deal.fxUsd!.times(ev.newRate));
          const delta = newP.minus(deal.principal);
          if (delta.isZero()) continue;
          const newAccrued = deal.accrued.isZero() ? ZERO : round2(deal.accrued.times(newP).div(deal.principal));
          const accDelta = newAccrued.minus(deal.accrued);
          const liability = deal.side === 'liability';
          const sign = liability ? D(1) : D(-1);
          postEntry(bank, {
            day: ctx.day, kind: 'fx_revaluation', memo: 'Валютная переоценка', dealId: deal.id,
            lines: liability
              ? [
                { account: 'FX_RESULT', amount: delta.plus(accDelta) },
                { account: PRINCIPAL_ACCOUNT[deal.kind], amount: delta.neg() },
                { account: 'ACCRUED_PAYABLE', amount: accDelta.neg() },
              ]
              : [
                { account: PRINCIPAL_ACCOUNT[deal.kind], amount: delta },
                { account: 'ACCRUED_RECEIVABLE', amount: accDelta },
                { account: 'FX_RESULT', amount: delta.plus(accDelta).neg() },
              ],
          }, ctx);
          result = result.plus(delta.plus(accDelta).times(sign.neg()));
          deal.principal = newP;
          deal.carrying = newP;
          deal.accrued = newAccrued;
          touchDeal(bank, deal);
        }
        if (!result.isZero()) {
          say(bank, 'fx_change', `Курс доллара изменился с ${ctx.fxRate.toFixed(0)} до ${ev.newRate.toFixed(0)}. Валютная переоценка: ${result.gt(0) ? 'прибыль' : 'убыток'} ${formatSum(result.abs())}.`);
        }
      }
      next.fxRate = ev.newRate;
      say(null, 'event', `Курс доллара изменился: был ${ctx.fxRate.toFixed(0)}, стал ${ev.newRate.toFixed(0)} сумов.`);
      break;
    }

    case 'big_depositor': {
      const bank = banks.find((b) => b.id === ev.bankId);
      if (bank && bank.status === 'active') {
        const offer: Offer = {
          id: ctx.newId(), bankId: bank.id, kind: 'deposit_corp', amount: ev.amount, termDays: ev.termDays, rate: ev.rate,
          expiresDay: ev.expiresDay, status: 'open',
        };
        bank.offers.push(offer);
        bank.pending.offersTouched.add(offer.id);
        say(bank, 'big_depositor',
          `Появился крупный вкладчик: он готов внести ${formatSum(ev.amount)} на ${ev.termDays} дн. под ${formatPercent(ev.rate)} годовых. `
          + `Предложение действует до ${dayLabel(ev.expiresDay, ctx.config.daysInMonth)}. Откройте «Привлечь деньги», чтобы принять его.`);
      }
      break;
    }

    case 'early_repayment': {
      const targets = ev.bankIds ? active.filter((b) => ev.bankIds!.includes(b.id)) : active;
      for (const bank of targets) {
        let received = ZERO;
        for (const deal of bank.deals.filter((d) => d.kind === 'loan' && d.status === 'active' && d.counterpartyId === ev.borrowerId)) {
          received = received.plus(deal.principal).plus(unpaidInterest(deal));
          prepayLoan(bank, next, deal);
        }
        if (received.gt(0)) {
          say(bank, 'early_repayment',
            `Заёмщик «${nameOf(ev.borrowerId)}» досрочно вернул кредит: банк получил ${formatSum(received)}. Будущих процентов по этому кредиту не будет — деньги можно выдать дальше.`);
        }
      }
      break;
    }

    case 'inspection': {
      for (const bank of active.filter((b) => ev.bankIds.includes(b.id))) {
        const bad = computeNorms(bank, ctx).filter((n) => !n.ok);
        let total = ZERO;
        for (const n of bad) {
          const fine = round2(penaltyFor(n, ctx.config).times(ctx.config.inspection.fineMultiplier));
          const v: Violation = {
            id: ctx.newId(), bankId: bank.id, day: ctx.day, norm: n.key, value: n.value, limit: n.limit, shortfall: n.shortfall,
            fine, reason: `Внеплановая проверка: ${n.message}`,
          };
          bank.violations.push(v);
          bank.pending.violationsNew.push(v);
          postEntry(bank, {
            day: ctx.day, kind: 'fine_inspection', memo: `Штраф по итогам проверки: ${n.label}`,
            lines: [{ account: 'EXP_FINES', amount: fine }, { account: 'CASH', amount: fine.neg() }],
          }, ctx);
          total = total.plus(fine);
        }
        coverShortfall(bank, ctx, ZERO, false);
        say(bank, 'inspection', bad.length
          ? `Внеплановая проверка регулятора нашла нарушений: ${bad.length}. Штраф по итогам проверки — ${formatSum(total)}.`
          : 'Внеплановая проверка регулятора прошла без нарушений. Штрафов нет.');
      }
      break;
    }
  }
  return { news, ctx: next };
}

