import { assertGame } from '@/server/admin';
import { json, withAdmin } from '@/server/http';
import { setPaused } from '@/server/service';

export const dynamic = 'force-dynamic';

/** Поставить игру на паузу: операции игроков закрыты, дни закрывать можно. */
export const POST = withAdmin(async ({ sql, params }) => {
  await assertGame(sql, params.gameId);
  await setPaused(sql, params.gameId, true);
  return json({ ok: true });
});
