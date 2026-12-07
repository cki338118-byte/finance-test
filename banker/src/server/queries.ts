import type { BankState, GameContext } from '../engine/types';
import type { Sql } from './db';
import { loadBank, loadGame } from './persistence';

/** Состояние банка и игры для чтения (без блокировок). */
export async function loadState(sql: Sql, bankId: string, gameId: string): Promise<{ bank: BankState; ctx: GameContext }> {
  const [bank, ctx] = await Promise.all([loadBank(sql, bankId), loadGame(sql, gameId)]);
  return { bank, ctx };
}
