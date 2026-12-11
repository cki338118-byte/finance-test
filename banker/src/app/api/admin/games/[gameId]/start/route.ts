import { assertGame } from '@/server/admin';
import { json, withAdmin } from '@/server/http';
import { startGame } from '@/server/service';

export const dynamic = 'force-dynamic';

/** Начать игру: из черновика — в идущую, день 1. */
export const POST = withAdmin(async ({ sql, params }) => {
  await assertGame(sql, params.gameId);
  await startGame(sql, params.gameId);
  return json({ ok: true });
});
