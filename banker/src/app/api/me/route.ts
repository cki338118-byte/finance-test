import type { MeResponse } from '@/lib/api-types';
import { json, withBank } from '@/server/http';
import { loadGame } from '@/server/persistence';

export const dynamic = 'force-dynamic';

export const GET = withBank(async ({ bankId, gameId, sql, viewer }) => {
  const ctx = await loadGame(sql, gameId);
  const [g] = await sql`select name, lesson_end from banker.games where id = ${gameId}`;
  const [b] = await sql`select name, status from banker.banks where id = ${bankId}`;
  const body: MeResponse = {
    bank: { id: bankId, name: b.name as string, status: b.status as 'active' | 'revoked' },
    viewer,
    game: {
      id: gameId, name: g.name as string, status: ctx.status, day: ctx.day, totalDays: ctx.totalDays,
      daysLeft: Math.max(0, ctx.totalDays - ctx.day + 1), daysInMonth: ctx.config.daysInMonth,
      lessonEnd: g.lesson_end ? new Date(g.lesson_end as string).toISOString() : null,
      showRating: ctx.options.showRating,
    },
  };
  return json(body);
});
