/**
 * Формы ответов API администратора, как их видит клиент (деньги — строки в сумах, ставки — строки-доли).
 * Файл безопасно импортировать и на сервере, и в браузере.
 */
import type { GameOptions } from '../engine/gameOptions';

export interface AdminGameRow {
  id: string; name: string; status: 'draft' | 'running' | 'paused' | 'finished';
  day: number; totalDays: number; teams: number; lessonEnd: string | null; createdAt: string;
}

export type TrafficLevel = 'green' | 'yellow' | 'red';

/** Строка таблицы банков на панели игры. Деньги — строки в сумах. */
export interface AdminBankRow {
  id: string; name: string; status: 'active' | 'revoked'; traffic: TrafficLevel;
  capital: string; monthProfit: string; totalProfit: string; deposits: string; loans: string; freeCash: string;
  violations: number; fines: string;
  nextGap: { day: number; dayLabel: string; shortfall: string } | null;
  norms: { key: string; label: string; ok: boolean }[];
}

export interface AdminGameResponse { game: AdminGameRow & { options: GameOptions }; banks: AdminBankRow[] }

export interface TeamPassword { bankId: string; name: string; password: string }

export interface AdminGamesResponse { games: AdminGameRow[] }
export interface CreatedGameResponse { gameId: string; teams: TeamPassword[] }

export type { GameOptions };
