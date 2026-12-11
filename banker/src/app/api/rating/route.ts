import { fail, json, withBank } from '@/server/http';
import { loadGame } from '@/server/persistence';
import { listRatingRows } from '@/server/queries';
import { buildRating } from '@/server/views';

export const dynamic = 'force-dynamic';

export const GET = withBank(async ({ bankId, gameId, sql }) => {
  const ctx = await loadGame(sql, gameId);
  if (!ctx.options.showRating) return fail(403, 'rating_hidden', 'Преподаватель скрыл рейтинг до конца игры.');
  return json(buildRating(await listRatingRows(sql, gameId), bankId));
});
