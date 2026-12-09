import { maxBorrowerRate } from '../engine/assets';
import { capitalOf } from '../engine/norms';
import type { GameEvent } from '../engine/events';
import { BN, D } from '../engine/money';
import type { InterestMode, OperationInput } from '../engine/types';
import { generatePassword, setGameOptions } from './admin';
import { hashPasswordAsync } from './auth';
import type { Sql } from './db';
import { loadBank, loadGame } from './persistence';
import { InputError, addBank, closeDay, commitOp, createGame, placeOrder, startGame, takeOrder, triggerEvent } from './service';

/**
 * Демо-игра: пять банков с разными стратегиями проигрывают заранее заданный сценарий действий через те же функции
 * сервера, что и экраны игрока (`commitOp`, `placeOrder`, `takeOrder`), плюс несколько событий преподавателя.
 * В сценарии нет готовых цифр и случайности: суммы и ставки заданы действиями, а ставки кредитов считаются от
 * текущей максимальной ставки заёмщика, поэтому сценарий не расходится с настройками игры.
 * Игра останавливается на заданном дне (по умолчанию 12-м) идущей: преподаватель продолжает её с панели.
 */

export type DemoKey = 'careful' | 'lender' | 'interbank' | 'risky' | 'balanced';

export const DEMO_TEAMS: { key: DemoKey; name: string; style: string }[] = [
  { key: 'careful', name: 'Осторожный', style: 'Осторожный: хранит деньги в облигациях, кредиты даёт только самым надёжным заёмщикам (рейтинг A).' },
  { key: 'lender', name: 'Кредитный', style: 'Агрессивный по кредитам: привлекает много депозитов и раздаёт кредиты рискованным заёмщикам под высокие ставки.' },
  { key: 'interbank', name: 'Межбанковский', style: 'Зависит от межбанка: занимает деньги у других банков и сразу вкладывает их в кредиты.' },
  { key: 'risky', name: 'Рисковый', style: 'Любит риск нормативов: выдаёт огромные кредиты в одни руки и платит штрафы, в том числе после проверки регулятора.' },
  { key: 'balanced', name: 'Сбалансированный', style: 'Сбалансированный: всего понемногу — вклады, кредиты, облигации, и предлагает свободные деньги другим банкам.' },
];

export interface DemoResult {
  gameId: string;
  stoppedAtDay: number;
  teams: { bankId: string; name: string; style: string; password: string }[];
  /** Действия сценария, которые движок отклонил (в норме пусто): «День 3 · Рисковый: … — причина». */
  skipped: string[];
}

const COLLATERAL_ORDER = ['none', 'guarantee', 'equipment', 'real_estate', 'cash'];

interface Runner {
  sql: Sql;
  gameId: string;
  banks: Record<DemoKey, string>;
  orders: Map<string, string>;
  skipped: string[];
  day: number;
  seq: number;
}

/** Результат шага: `null` — выполнено, строка — причина, по которой действие не выполнено. */
type Outcome = string | null;
interface Step { day: number; bank: DemoKey | null; label: string; run: (r: Runner) => Promise<Outcome> }

const nameOf = (key: DemoKey) => DEMO_TEAMS.find((t) => t.key === key)!.name;
const nextKey = (r: Runner) => `demo-${r.gameId.slice(0, 8)}-${String(++r.seq).padStart(4, '0')}`;

async function op(r: Runner, bank: DemoKey, input: OperationInput): Promise<Outcome> {
  const res = await commitOp(r.sql, { bankId: r.banks[bank], idempotencyKey: nextKey(r), input });
  return res.status === 'rejected' ? res.blockers[0]?.message ?? 'операция отклонена' : null;
}

/**
 * Кредит заёмщику: вид, обеспечение и ставка подбираются по правилам игры (ставка — на 2 пункта ниже максимальной).
 * С `careful` сумма урезается так, чтобы все кредиты этому заёмщику вместе не доходили до лимита крупного риска
 * (стартовый банк уже держит около 20% капитала у каждого из 18 заёмщиков, поэтому «осторожным» остаётся немного места).
 */
async function loan(r: Runner, bank: DemoKey, borrowerId: string, amountBn: number, termDays: number, mode: InterestMode = 'at_maturity', careful = false): Promise<Outcome> {
  const ctx = await loadGame(r.sql, r.gameId);
  const br = ctx.borrowers.find((b) => b.id === borrowerId);
  if (!br) return `заёмщика ${borrowerId} нет в каталоге`;
  if (careful) {
    const state = await loadBank(r.sql, r.banks[bank]);
    const exposure = state.deals.filter((d) => d.kind === 'loan' && d.status === 'active' && d.counterpartyId === borrowerId).reduce((a, d) => a.plus(d.principal), BN(0));
    const room = capitalOf(state).times(ctx.config.norms.largeExposure.limit).times('0.9').minus(exposure); // 10% запаса под лимитом
    const wanted = BN(amountBn);
    const allowed = room.lt(wanted) ? room.div(BN('0.5')).floor().times(BN('0.5')) : wanted; // кратно 0,5 млрд
    if (allowed.lt(BN(1))) return `у заёмщика ${borrowerId} нет места под лимитом крупного риска`;
    amountBn = allowed.div(BN(1)).toNumber(); // float-ok: только число для описания суммы в млрд, деньги остаются Decimal
  }
  const loanType = br.loanTypes[0];
  const lt = ctx.config.loanTypes[loanType];
  const collateral = COLLATERAL_ORDER.find((c) => lt.collaterals.includes(c) && br.collaterals.includes(c));
  if (!collateral) return `для заёмщика ${borrowerId} нет подходящего обеспечения`;
  return op(r, bank, {
    type: 'loan', loanType, borrowerId, amount: BN(amountBn), rate: maxBorrowerRate(br, ctx).minus(D('0.02')),
    termDays: Math.min(termDays, lt.maxDays), collateral, paymentMode: mode,
  });
}

const raise = (bank: DemoKey, instrument: 'deposit_retail' | 'deposit_corp', amountBn: number, termDays: number): Step['run'] => (r) =>
  op(r, bank, { type: 'raise', instrument, amount: BN(amountBn), termDays });

async function place(r: Runner, bank: DemoKey, ref: string, side: 'offer' | 'request', amountBn: number, ratePct: string, termDays: number): Promise<Outcome> {
  const res = await placeOrder(r.sql, { bankId: r.banks[bank], idempotencyKey: nextKey(r), side, amount: BN(amountBn), rate: D(ratePct).div(100), termDays });
  if ('blockers' in res) return res.blockers[0]?.message ?? 'заявка отклонена';
  r.orders.set(ref, res.orderId);
  return null;
}

async function take(r: Runner, bank: DemoKey, ref: string, amountBn: number): Promise<Outcome> {
  const orderId = r.orders.get(ref);
  if (!orderId) return `заявки «${ref}» нет (её не удалось разместить)`;
  const res = await takeOrder(r.sql, { bankId: r.banks[bank], orderId, amount: BN(amountBn), idempotencyKey: nextKey(r) });
  return 'blockers' in res ? res.blockers[0]?.message ?? 'заявка не принята' : null;
}

async function event(r: Runner, ev: GameEvent): Promise<Outcome> {
  await triggerEvent(r.sql, r.gameId, ev);
  return null;
}

/** Принять предложение крупного вкладчика, появившееся у банка (первое открытое). */
async function acceptOffer(r: Runner, bank: DemoKey): Promise<Outcome> {
  const state = await loadBank(r.sql, r.banks[bank]);
  const offer = state.offers.find((o) => o.status === 'open');
  if (!offer) return 'открытых предложений вкладчика нет';
  return op(r, bank, { type: 'accept_offer', offerId: offer.id });
}

const ev = (e: (r: Runner) => GameEvent): Step['run'] => (r) => event(r, e(r));

/** Сценарий по дням. Порядок шагов внутри дня важен: заявку сначала размещают, потом принимают. */
function script(): Step[] {
  const S = (day: number, bank: DemoKey | null, label: string, run: Step['run']): Step => ({ day, bank, label, run });
  return [
    // день 1: все строят баланс
    S(1, 'balanced', 'предлагает 30 млрд на рынке на 10 дней под 16%', (r) => place(r, 'balanced', 'balanced-1', 'offer', 30, '16', 10)),
    S(1, 'interbank', 'занимает 30 млрд на рынке', (r) => take(r, 'interbank', 'balanced-1', 30)),
    S(1, 'careful', 'привлекает депозиты населения 30 млрд на 30 дней', raise('careful', 'deposit_retail', 30, 30)),
    S(1, 'careful', 'покупает облигации на 40 млрд', (r) => op(r, 'careful', { type: 'bond_buy', termDays: 30, face: BN(40) })),
    S(1, 'lender', 'привлекает депозиты предприятий 80 млрд на 30 дней', raise('lender', 'deposit_corp', 80, 30)),
    S(1, 'lender', 'привлекает депозиты населения 60 млрд на 30 дней', raise('lender', 'deposit_retail', 60, 30)),
    S(1, 'lender', 'кредит «Фермеры Ферганы»', (r) => loan(r, 'lender', 'b16', 25, 30)),
    S(1, 'lender', 'кредит «АвтоСервис Групп»', (r) => loan(r, 'lender', 'b13', 30, 30)),
    S(1, 'lender', 'кредит «Горная компания Север»', (r) => loan(r, 'lender', 'b14', 30, 30)),
    S(1, 'lender', 'кредит «Отель Самарканд»', (r) => loan(r, 'lender', 'b15', 25, 30)),
    S(1, 'lender', 'кредит «Рискстрой»', (r) => loan(r, 'lender', 'b18', 20, 30)),
    S(1, 'lender', 'кредит «Стартап-Фабрика»', (r) => loan(r, 'lender', 'b19', 20, 20)),
    S(1, 'interbank', 'кредит «СтройИнвест» на деньги с рынка', (r) => loan(r, 'interbank', 'b05', 40, 20)),
    S(1, 'risky', 'привлекает депозиты предприятий 100 млрд на 30 дней', raise('risky', 'deposit_corp', 100, 30)),
    S(1, 'risky', 'привлекает депозиты населения 100 млрд на 30 дней', raise('risky', 'deposit_retail', 100, 30)),
    S(1, 'risky', 'огромный кредит «ТекстильПлюс»', (r) => loan(r, 'risky', 'b06', 85, 30)),
    S(1, 'risky', 'огромный кредит «ПищеПром»', (r) => loan(r, 'risky', 'b07', 85, 30)),
    S(1, 'risky', 'огромный кредит «Мебель-Центр»', (r) => loan(r, 'risky', 'b09', 85, 30)),
    S(1, 'balanced', 'привлекает депозиты предприятий 30 млрд на 30 дней', raise('balanced', 'deposit_corp', 30, 30)),
    S(1, 'balanced', 'кредит «ЭнергоСервис»', (r) => loan(r, 'balanced', 'b02', 20, 30, 'interest_day', true)),
    S(1, 'balanced', 'покупает облигации на 20 млрд', (r) => op(r, 'balanced', { type: 'bond_buy', termDays: 30, face: BN(20) })),
    // день 2–3: межбанк «Межбанковского» и осторожные кредиты
    S(2, 'interbank', 'просит в долг 20 млрд на 5 дней под 17%', (r) => place(r, 'interbank', 'interbank-1', 'request', 20, '17', 5)),
    S(3, 'careful', 'даёт в долг 20 млрд «Межбанковскому»', (r) => take(r, 'careful', 'interbank-1', 20)),
    S(3, 'careful', 'кредит «Агро-Юг»', (r) => loan(r, 'careful', 'b01', 15, 30, 'at_maturity', true)),
    S(3, 'careful', 'кредит «ЭнергоСервис»', (r) => loan(r, 'careful', 'b02', 15, 30, 'at_maturity', true)),
    S(3, 'interbank', 'кредит «ТекстильПлюс»', (r) => loan(r, 'interbank', 'b06', 20, 25)),
    // день 4: ставки растут
    S(4, null, 'событие: ставки выросли на 1 пункт', ev(() => ({ type: 'rate_hike', deltaRate: D('0.01') }))),
    S(4, 'balanced', 'кредит «ИТ-Парк»', (r) => loan(r, 'balanced', 'b08', 20, 30, 'at_maturity', true)),
    S(4, 'balanced', 'кредит «Торговый дом Восток»', (r) => loan(r, 'balanced', 'b10', 15, 30, 'at_maturity', true)),
    // день 5: «Кредитный» раздаёт ещё
    S(5, 'lender', 'кредит «Клиенты с высокой долговой нагрузкой»', (r) => loan(r, 'lender', 'b17', 20, 30)),
    S(5, 'lender', 'кредит «Сеть кафе Гастро»', (r) => loan(r, 'lender', 'b12', 15, 30)),
    // день 6–7: крупный вкладчик, курс, предложения на рынке
    S(6, null, 'событие: крупный вкладчик приходит в «Межбанковский»', (r) => event(r, { type: 'big_depositor', bankId: r.banks.interbank, amount: BN(20), termDays: 30, rate: D('0.17'), expiresDay: 9 })),
    S(7, 'interbank', 'принимает предложение крупного вкладчика', (r) => acceptOffer(r, 'interbank')),
    S(7, null, 'событие: курс доллара вырос до 12 300', ev(() => ({ type: 'fx_change', newRate: D('12300') }))),
    S(7, 'balanced', 'предлагает 20 млрд на рынке на 7 дней под 16%', (r) => place(r, 'balanced', 'balanced-2', 'offer', 20, '16', 7)),
    // день 8: массовое снятие вкладов у «Кредитного», «Межбанковский» снова занимает
    S(8, null, 'событие: клиенты «Кредитного» забрали 5% вкладов', (r) => event(r, { type: 'mass_withdrawal', share: D('0.05'), bankIds: [r.banks.lender] })),
    S(8, 'interbank', 'занимает 20 млрд на рынке', (r) => take(r, 'interbank', 'balanced-2', 20)),
    S(9, 'careful', 'кредит «МедТех»', (r) => loan(r, 'careful', 'b04', 10, 30, 'at_maturity', true)),
    // день 10: проверка регулятора у «Рискового»
    S(10, null, 'событие: регулятор проверил «Рискового»', (r) => event(r, { type: 'inspection', bankIds: [r.banks.risky] })),
    S(11, 'balanced', 'предлагает 15 млрд на рынке на 5 дней под 16%', (r) => place(r, 'balanced', 'balanced-3', 'offer', 15, '16', 5)),
  ];
}

/** Создаёт демо-игру и проигрывает сценарий до `stopDay`; при любой ошибке недостроенная игра удаляется. */
export async function createDemoGame(sql: Sql, o: { name?: string; stopDay?: number } = {}): Promise<DemoResult> {
  const stopDay = o.stopDay ?? 12;
  if (!Number.isInteger(stopDay) || stopDay < 2 || stopDay > 30) throw new InputError('День остановки демо-игры — целое число от 2 до 30.');
  const { gameId } = await createGame(sql, { name: o.name ?? 'Демо-игра', totalDays: 30, seed: 20261207 });
  try {
    const teams: DemoResult['teams'] = [];
    const banks = {} as Record<DemoKey, string>;
    for (const t of DEMO_TEAMS) {
      const password = generatePassword();
      const { bankId } = await addBank(sql, gameId, { name: t.name, passwordHash: await hashPasswordAsync(password) });
      banks[t.key] = bankId;
      teams.push({ bankId, name: t.name, style: t.style, password });
    }
    await setGameOptions(sql, gameId, { autoInspection: false }); // штрафы — только по событию сценария: итог не зависит от случайности
    await startGame(sql, gameId);

    const runner: Runner = { sql, gameId, banks, orders: new Map(), skipped: [], day: 1, seq: 0 };
    const steps = script();
    for (let day = 1; day < stopDay; day++) {
      runner.day = day;
      for (const step of steps.filter((s) => s.day === day)) {
        const why = await step.run(runner);
        if (why) runner.skipped.push(`День ${day} · ${step.bank ? nameOf(step.bank) : 'событие'}: ${step.label} — ${why}`);
      }
      await closeDay(sql, gameId, day);
    }
    return { gameId, stoppedAtDay: stopDay, teams, skipped: runner.skipped };
  } catch (e) {
    await sql`delete from banker.games where id = ${gameId}`;
    throw e;
  }
}
