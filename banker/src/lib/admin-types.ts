/**
 * Формы ответов API администратора, как их видит клиент (деньги — строки в сумах, ставки — строки-доли).
 * Файл безопасно импортировать и на сервере, и в браузере.
 */
import type { GameOptions } from '../engine/gameOptions';
import type { AppliedChange, SettingView } from '../engine/settings';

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

export interface BorrowerSetting {
  id: string; name: string; sector: string; rating: 'A' | 'B' | 'C' | 'D';
  /** Сколько заёмщик готов занять у всех банков, млрд сумов («600»). */
  demandLimit: string;
  /** Максимальная ставка, которую согласен платить заёмщик (без сдвига рынка), проценты («19»). */
  maxRatePercent: string;
}
export interface SettingsLogRow { id: number; day: number; author: string; items: AppliedChange[]; createdAt: string }
export interface SettingsPage {
  settings: SettingView[]; borrowers: BorrowerSetting[]; options: GameOptions; fxRate: string; log: SettingsLogRow[];
}

export interface TeamPassword { bankId: string; name: string; password: string }

export interface AdminGamesResponse { games: AdminGameRow[] }
export interface CreatedGameResponse { gameId: string; teams: TeamPassword[] }

/** Проведённое событие в списке преподавателя; `auto` — вызвано самой игрой (случайный дефолт), а не преподавателем. */
export interface AdminEventRow { id: string; day: number; type: string; title: string; description: string; auto: boolean; createdAt: string }
export interface AdminEventsResponse { events: AdminEventRow[] }

export type { AppliedChange, GameOptions, SettingView };
