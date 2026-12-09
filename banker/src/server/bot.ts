import type Decimal from 'decimal.js';
import { maxBorrowerRate } from '../engine/assets';
import { dashboard } from '../engine/dashboard';
import { BN, D, ZERO } from '../engine/money';
import { capitalOf, computeNorms } from '../engine/norms';
import { solveAllGaps } from '../engine/options';
import { fundingQuote } from '../engine/pricing';
import { BOT_STYLE_LIST, isBotStyle, type BotStyle } from '../lib/bot-styles';
import type { BankState, GameContext, OperationInput, Rating } from '../engine/types';
import type { Sql } from './db';
import { loadState } from './queries';
import { commitOp, previewOp } from './service';

/**
 * Бот-банк: обычный банк игры, которым управляют простые фиксированные правила (без ИИ и случайности).
 * Раз в игровой день, перед закрытием дня, он проводит не больше трёх операций теми же функциями, что и игроки.
 * Одинаковое состояние банка даёт одинаковый ход.
 */
export { isBotStyle, type BotStyle };

const textOf = (key: BotStyle) => {
  const { name, title, blurb } = BOT_STYLE_LIST.find((x) => x.key === key)!;
  return { name, title, blurb };
};

interface StyleDef {
  name: string; title: string; blurb: string;
  /** Каким заёмщикам даёт в долг. */
  ratings: Rating[];
  /** «yield» — лучшая доходность за вычетом ожидаемых потерь, «rate» — самая высокая ставка. */
  pick: 'yield' | 'rate';
  /** Запас денег как доля всех привлечённых средств. */
  bufferShare: Decimal;
  /** Какую долю свободных денег выдаёт в кредиты за день. */
  lendShare: Decimal;
  /** Какую долю лимита крупного риска на одного заёмщика не переступает (стартовый банк уже держит у каждого около 80%). */
  exposureShare: Decimal;
  /** Сколько привлекает за день, когда свободных денег нет, млрд сумов. */
  growthBn: number;
}

export const BOT_STYLES: Record<BotStyle, StyleDef> = {
  careful: {
    ...textOf('careful'), ratings: ['A', 'B'], pick: 'yield',
    bufferShare: D('0.12'), lendShare: D('0.5'), exposureShare: D('0.9'), growthBn: 5,
  },
  balanced: {
    ...textOf('balanced'), ratings: ['A', 'B', 'C'], pick: 'yield',
    bufferShare: D('0.08'), lendShare: D('0.7'), exposureShare: D('0.95'), growthBn: 10,
  },
  bold: {
    ...textOf('bold'), ratings: ['A', 'B', 'C', 'D'], pick: 'rate',
    bufferShare: D('0.05'), lendShare: D('0.9'), exposureShare: D('0.98'), growthBn: 20,
  },
};


const MAX_LOANS_PER_DAY = 2;
/** Дней, за которые бот начинает закрывать надвигающийся кассовый разрыв. */
const GAP_HORIZON = 5;
const LOAN_TERM = 30;
const COLLATERAL_ORDER = ['cash', 'real_estate', 'guarantee', 'equipment', 'none'];
const HALF = BN('0.5');

/** Самый дешёвый из вариантов, которые можно провести кнопкой (доступны, исполнимы, есть готовая операция). */
export function cheapestExecutable<T extends { available: boolean; executable: boolean; input: unknown; cost: Decimal }>(options: T[]): T | null {
  return options
    .filter((o) => o.available && o.executable && o.input)
    .reduce<T | null>((m, o) => (!m || o.cost.lt(m.cost) ? o : m), null);
}

const floorToHalf = (x: Decimal): Decimal => x.div(HALF).floor().times(HALF);
const ceilToHalf = (x: Decimal): Decimal => x.div(HALF).ceil().times(HALF);

/**
 * Что бот делает сегодня. Чистая функция: смотрит на банк и игру, ничего не меняет.
 * 1) надвигается кассовый разрыв — закрывает его самым дешёвым исполнимым способом из «Календаря денег» (если такого нет —
 *    привлекает недостающее у населения) и на этом всё;
 * 2) нарушен хотя бы один норматив — ждёт;
 * 3) есть свободные деньги сверх запаса и выплат ближайшей недели — выдаёт до двух кредитов;
 * 4) свободных денег нет — привлекает розничный депозит на 30 дней (завтра выдаст).
 */
export function planBotDay(bank: BankState, ctx: GameContext, style: BotStyle): OperationInput[] {
  if (bank.status !== 'active' || ctx.status !== 'running') return [];
  const def = BOT_STYLES[style];
  const cfg = ctx.config;

  const gaps = solveAllGaps(bank, ctx, { interbankBestRate: null }).filter((g) => g.gap.startDay <= ctx.day + GAP_HORIZON);
  if (gaps.length) {
    const best = cheapestExecutable(gaps[0].solution.options);
    if (best?.input) return [best.input];
    // подходящего способа нет (межбанк бот не использует): берёт недостающее у населения, не выходя за дневной лимит
    const left = fundingQuote(bank, ctx, 'deposit_retail', LOAN_TERM, false).limitLeftToday;
    let amount = ceilToHalf(gaps[0].solution.need);
    if (left !== null && left.lt(amount)) amount = floorToHalf(left);
    return amount.gte(cfg.limits.minLot) ? [{ type: 'raise', instrument: 'deposit_retail', amount, termDays: LOAN_TERM }] : [];
  }
  if (computeNorms(bank, ctx).some((n) => !n.ok)) return [];

  const kpis = dashboard(bank, ctx).kpis;
  const kpi = (key: string): Decimal => kpis.find((k) => k.key === key)?.value ?? ZERO;
  const liabilities = bank.deals.filter((d) => d.side === 'liability' && d.status === 'active').reduce((s, d) => s.plus(d.principal), ZERO);
  let spare = kpi('free_cash').minus(kpi('upcoming')).minus(liabilities.times(def.bufferShare));

  if (spare.lt(cfg.limits.minLot)) {
    const left = fundingQuote(bank, ctx, 'deposit_retail', LOAN_TERM, false).limitLeftToday;
    let amount = BN(def.growthBn);
    if (left !== null && left.lt(amount)) amount = floorToHalf(left);
    return amount.gte(cfg.limits.minLot) ? [{ type: 'raise', instrument: 'deposit_retail', amount, termDays: LOAN_TERM }] : [];
  }

  const capital = capitalOf(bank);
  const exposure = new Map<string, Decimal>();
  for (const d of bank.deals) {
    if (d.kind === 'loan' && d.status === 'active' && d.counterpartyId) exposure.set(d.counterpartyId, (exposure.get(d.counterpartyId) ?? ZERO).plus(d.principal));
  }
  const cap = capital.times(cfg.norms.largeExposure.limit).times(def.exposureShare);
  const perLoan = capital.times('0.06'); // один кредит — не больше шестой части лимита капитала

  type Candidate = { id: string; loanType: string; collateral: string; rate: Decimal; score: Decimal; room: Decimal };
  const candidates: Candidate[] = [];
  for (const br of ctx.borrowers) {
    if (!def.ratings.includes(br.rating)) continue;
    const loanType = br.loanTypes[0];
    const lt = cfg.loanTypes[loanType];
    const collateral = COLLATERAL_ORDER.find((c) => lt.collaterals.includes(c) && br.collaterals.includes(c));
    if (!collateral) continue;
    const demandLeft = br.demandLimit.minus(ctx.borrowerUsage[br.id] ?? ZERO);
    const room = minOf(cap.minus(exposure.get(br.id) ?? ZERO), demandLeft);
    if (room.lt(cfg.limits.minLot)) continue;
    const rate = maxBorrowerRate(br, ctx).minus(D('0.02'));
    const lossPerYear = cfg.pdPerMonth[br.rating].times(12).times(cfg.lgd[collateral] ?? cfg.lgd.none);
    candidates.push({ id: br.id, loanType, collateral, rate, room, score: def.pick === 'rate' ? rate : rate.minus(lossPerYear) });
  }
  candidates.sort((a, b) => b.score.comparedTo(a.score) || a.id.localeCompare(b.id));

  const ops: OperationInput[] = [];
  for (const c of candidates) {
    if (ops.length >= MAX_LOANS_PER_DAY) break;
    const lt = cfg.loanTypes[c.loanType];
    const amount = floorToHalf(minOf(spare.times(def.lendShare), c.room, perLoan));
    if (amount.lt(cfg.limits.minLot)) continue;
    ops.push({
      type: 'loan', loanType: c.loanType, borrowerId: c.id, amount, rate: c.rate,
      termDays: Math.min(LOAN_TERM, lt.maxDays), collateral: c.collateral, paymentMode: 'at_maturity',
    });
    spare = spare.minus(amount);
  }
  return ops;
}

function minOf(...xs: Decimal[]): Decimal {
  return xs.reduce((m, x) => (x.lt(m) ? x : m));
}

/**
 * Один игровой день бота: план по правилам, затем каждая операция подтверждается обычным путём (commitOp).
 * Новый кредит сначала проходит предпросмотр и не проводится, если создаёт нарушение норматива.
 * Ключ операции — банк, день и номер в плане, поэтому повторный запуск того же дня ничего не удваивает.
 * Возвращает число проведённых операций.
 */
export async function playBotDay(sql: Sql, bankId: string, gameId: string, style: BotStyle): Promise<number> {
  const { bank, ctx } = await loadState(sql, bankId, gameId);
  let done = 0;
  for (const [i, input] of planBotDay(bank, ctx, style).entries()) {
    let expectedHash: string | undefined;
    if (input.type === 'loan') {
      const preview = await previewOp(sql, bankId, input);
      if (!preview.ok || preview.normImpact.some((n) => n.newViolation)) continue;
      expectedHash = preview.termsHash;
    }
    const r = await commitOp(sql, { bankId, idempotencyKey: `bot-${bankId}-d${ctx.day}-${i}`, input, expectedHash });
    if (r.status === 'applied') done++;
  }
  return done;
}

/** Ход всех действующих ботов игры. Сбой одного бота пишется в журнал сервера и не мешает ни другим, ни закрытию дня. */
export async function playBots(sql: Sql, gameId: string): Promise<void> {
  const bots = await sql`select id, bot_style from banker.banks where game_id = ${gameId} and is_bot and status = 'active' order by id`;
  for (const b of bots) {
    try {
      if (!isBotStyle(b.bot_style)) throw new Error(`неизвестный стиль бота «${String(b.bot_style)}»`);
      await playBotDay(sql, b.id as string, gameId, b.bot_style);
    } catch (e) {
      console.error(`[banker] бот ${String(b.id)}: ход дня не выполнен:`, e);
    }
  }
}
