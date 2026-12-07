/**
 * Форма JSON-ответов API, как её видит клиент: деньги — строки в сумах, ставки — строки-доли, дни — числа.
 * Файл безопасно импортировать и на сервере, и в браузере (никакого движка и node:*).
 */
export type Money = string;

export interface ApiErrorBody { error: { code: string; message: string }; blockers?: { code: string; message: string }[] }

export interface MeResponse {
  bank: { id: string; name: string; status: 'active' | 'revoked' };
  game: {
    id: string; name: string; status: 'draft' | 'running' | 'paused' | 'finished';
    day: number; totalDays: number; daysLeft: number; daysInMonth: number; lessonEnd: string | null;
  };
}
