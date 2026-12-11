import { assertGame } from '@/server/admin';
import { json, withAdmin } from '@/server/http';
import { setPaused } from '@/server/service';

export const dynamic = 'force-dynamic';

/** Продолжить игру после паузы. */
export const POST = withAdmin(async ({ sql, params }) => {
  await assertGame(sql, params.gameId);
  await setPaused(sql, params.gameId, false);
  return json({ ok: true });
});
