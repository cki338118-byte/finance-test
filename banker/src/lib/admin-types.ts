/**
 * Формы ответов API администратора, как их видит клиент (деньги — строки в сумах, ставки — строки-доли).
 * Файл безопасно импортировать и на сервере, и в браузере.
 */
import type { GameOptions } from '../engine/gameOptions';

export interface AdminGameRow {
  id: string; name: string; status: 'draft' | 'running' | 'paused' | 'finished';
  day: number; totalDays: number; teams: number; lessonEnd: string | null; createdAt: string;
}

export interface TeamPassword { bankId: string; name: string; password: string }

export interface AdminGamesResponse { games: AdminGameRow[] }
export interface CreatedGameResponse { gameId: string; teams: TeamPassword[] }

export type { GameOptions };
