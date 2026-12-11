import { defaultConfig, mergeConfig } from '@/engine/config';
import { defaultOptions, mergeOptions } from '@/engine/gameOptions';
import type { MeResponse } from '@/lib/api-types';
import { json, withBank } from '@/server/http';

export const dynamic = 'force-dynamic';

/**
 * Кто я и что с игрой. Экран спрашивает это каждые 5 секунд, поэтому всё берётся одним запросом из строк игры и банка
 * (настройки и параметры игры — те же, что дал бы loadGame: значения по умолчанию плюс изменения преподавателя).
 */
export const GET = withBank(async ({ bankId, gameId, sql, viewer }) => {
  const [r] = await sql`
    select g.name, g.lesson_end, g.status, g.current_day, g.total_days, g.config, g.options, b.name as bank_name, b.status as bank_status
    from banker.games g join banker.banks b on b.game_id = g.id
    where g.id = ${gameId} and b.id = ${bankId}`;
  if (!r) throw new Error('Игра не найдена');
  const totalDays = r.total_days as number;
  const day = r.current_day as number;
  const body: MeResponse = {
    bank: { id: bankId, name: r.bank_name as string, status: r.bank_status as 'active' | 'revoked' },
    viewer,
    game: {
      id: gameId, name: r.name as string, status: r.status, day, totalDays,
      daysLeft: Math.max(0, totalDays - day + 1), daysInMonth: mergeConfig(defaultConfig(), r.config).daysInMonth,
      lessonEnd: r.lesson_end ? new Date(r.lesson_end as string).toISOString() : null,
      showRating: mergeOptions(defaultOptions(), r.options).showRating,
    },
  };
  return json(body);
});
