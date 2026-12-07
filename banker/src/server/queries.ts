import { ACCOUNT_KIND } from '../engine/ledger';
import { D } from '../engine/money';
import type { AccountCode, BankState, GameContext } from '../engine/types';
import type { Sql } from './db';
import { loadBank, loadGame } from './persistence';

/** Состояние банка и игры для чтения (без блокировок). */
export async function loadState(sql: Sql, bankId: string, gameId: string): Promise<{ bank: BankState; ctx: GameContext }> {
  const [bank, ctx] = await Promise.all([loadBank(sql, bankId), loadGame(sql, gameId)]);
  return { bank, ctx };
}

const PROFIT_ACCOUNTS = (Object.keys(ACCOUNT_KIND) as AccountCode[]).filter((a) => ACCOUNT_KIND[a] === 'income' || ACCOUNT_KIND[a] === 'expense');

/** Чистая прибыль каждого банка игры = −(сумма проводок по счетам доходов и расходов); доход — кредит, поэтому знак меняется. */
export async function listRatingRows(sql: Sql, gameId: string): Promise<{ bankId: string; name: string; netProfit: ReturnType<typeof D>; status: 'active' | 'revoked' }[]> {
  const rows = await sql`
    select b.id, b.name, b.status, coalesce(sum(l.amount), 0)::text as raw
    from banker.banks b
    left join banker.entries e on e.bank_id = b.id
    left join banker.entry_lines l on l.entry_id = e.id and l.account = any(${PROFIT_ACCOUNTS as string[]})
    where b.game_id = ${gameId}
    group by b.id, b.name, b.status
    order by b.name`;
  return rows.map((x) => ({ bankId: x.id as string, name: x.name as string, netProfit: D(x.raw as string).neg(), status: x.status as 'active' | 'revoked' }));
}
