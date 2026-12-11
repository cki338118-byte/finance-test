import { ACCOUNT_KIND } from '../engine/ledger';
import { D, ZERO } from '../engine/money';
import type { AccountCode, BankState, GameContext } from '../engine/types';
import type { Sql } from './db';
import { journalSums, loadBank, loadGame } from './persistence';

/** Состояние банка и игры для чтения (без блокировок). */
export async function loadState(sql: Sql, bankId: string, gameId: string): Promise<{ bank: BankState; ctx: GameContext }> {
  const [bank, ctx] = await Promise.all([loadBank(sql, bankId), loadGame(sql, gameId)]);
  return { bank, ctx };
}

const PROFIT_ACCOUNTS = (Object.keys(ACCOUNT_KIND) as AccountCode[]).filter((a) => ACCOUNT_KIND[a] === 'income' || ACCOUNT_KIND[a] === 'expense');

/**
 * Чистая прибыль каждого банка игры = −(сумма проводок по счетам доходов и расходов); доход — кредит, поэтому знак меняется.
 * Суммы берутся из остатков истории проводок в памяти сервера (догружаются только новые проводки), а не перебором всех
 * строк проводок базы на каждый опрос рейтинга. Сложение Decimal точное, поэтому результат тот же до копейки.
 */
export async function listRatingRows(sql: Sql, gameId: string): Promise<{ bankId: string; name: string; netProfit: ReturnType<typeof D>; status: 'active' | 'revoked' }[]> {
  const rows = await sql`select id, name, status from banker.banks where game_id = ${gameId} order by name`;
  const sums = await Promise.all(rows.map((x) => journalSums(sql, x.id as string)));
  return rows.map((x, i) => ({
    bankId: x.id as string, name: x.name as string, status: x.status as 'active' | 'revoked',
    netProfit: PROFIT_ACCOUNTS.reduce((t, a) => t.plus(sums[i].get(a) ?? ZERO), ZERO).neg(),
  }));
}
