import { ApiFailure } from '@/lib/client/api';

/** Текст ошибки для преподавателя: «день уже закрыт» объясняется словами, остальное — сообщение сервера. */
export function adminErrorText(e: unknown): string {
  if (e instanceof ApiFailure) {
    if (e.code === 'stale_day') return 'День уже закрыт: вероятно, это сделали в другой вкладке. Данные на странице обновлены.';
    return e.message;
  }
  return 'Что-то пошло не так. Попробуйте ещё раз.';
}
