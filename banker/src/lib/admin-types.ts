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
  /** Банк ведёт бот (стиль и название); у обычных команд — null. */
  bot: { style: 'careful' | 'balanced' | 'bold'; title: string } | null;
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

/** Демо-игра: пять банков со сценарием на `stoppedAtDay`-м дне; `style` — стратегия команды словами; `skipped` — отклонённые движком действия сценария (в норме пусто). */
export interface CreatedDemoResponse { gameId: string; stoppedAtDay: number; teams: (TeamPassword & { style: string })[]; skipped: string[] }

export interface AdminGamesResponse { games: AdminGameRow[] }
export interface CreatedGameResponse { gameId: string; teams: TeamPassword[] }

/** Проведённое событие в списке преподавателя; `auto` — вызвано самой игрой (случайный дефолт), а не преподавателем. */
export interface AdminEventRow { id: string; day: number; type: string; title: string; description: string; auto: boolean; createdAt: string }
export interface AdminEventsResponse { events: AdminEventRow[] }

export type JournalGroup = 'all' | 'player' | 'payments' | 'fines' | 'system';
export const JOURNAL_GROUPS: { key: JournalGroup; label: string }[] = [
  { key: 'all', label: 'Все' }, { key: 'player', label: 'Операции игроков' }, { key: 'payments', label: 'Платежи' },
  { key: 'fines', label: 'Штрафы' }, { key: 'system', label: 'Служебные' },
];

/** Фильтр журнала. `before` — курсор: показать записи с номером меньше этого; `limit` — 1–200 (по умолчанию 100). */
export interface JournalFilter { bankId?: string; group?: JournalGroup; fromDay?: number; toDay?: number; text?: string; before?: number; limit?: number }

/** Строка журнала. `cash` — как изменились деньги банка (null — не менялись); `amount` — сумма проводки по дебету. */
export interface JournalRow {
  seq: number; day: number; bankId: string; bankName: string; kind: string; kindLabel: string; memo: string; cash: string | null; amount: string;
}
export interface JournalPage { rows: JournalRow[]; nextBefore: number | null }

export type { AppliedChange, GameOptions, SettingView };
