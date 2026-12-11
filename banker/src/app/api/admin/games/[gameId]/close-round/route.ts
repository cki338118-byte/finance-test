import { assertGame } from '@/server/admin';
import { json, withAdmin } from '@/server/http';
import { closeRound } from '@/server/service';

export const dynamic = 'force-dynamic';

/** Закрыть раунд: все дни закрыты, баланс всех банков сходится; итоговый рейтинг по чистой прибыли. */
export const POST = withAdmin(async ({ sql, params }) => {
  await assertGame(sql, params.gameId);
  return json(await closeRound(sql, params.gameId));
});
