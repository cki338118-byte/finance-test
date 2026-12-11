import { isUuid } from '@/server/admin';
import { sessionCookie, signSession } from '@/server/auth';
import { isHttps, json, withAdmin } from '@/server/http';
import { getSecret } from '@/server/runtime';
import { NotFoundError } from '@/server/service';

export const dynamic = 'force-dynamic';

const VIEW_SECONDS = 2 * 60 * 60;

/** «Зайти в банк»: выдаёт cookie игрока в режиме «только чтение» (два часа); банк должен принадлежать этой игре. */
export const POST = withAdmin(async ({ req, sql, params }) => {
  if (!isUuid(params.gameId) || !isUuid(params.bankId)) throw new NotFoundError('Банк не найден.');
  const [bank] = await sql`select session_epoch from banker.banks where id = ${params.bankId} and game_id = ${params.gameId}`;
  if (!bank) throw new NotFoundError('Банк не найден.');
  const token = await signSession({ bankId: params.bankId, gameId: params.gameId, viewer: true, epoch: bank.session_epoch as number }, getSecret(), VIEW_SECONDS);
  return json({ redirect: '/bank' }, 200, { 'set-cookie': sessionCookie(token, { secure: isHttps(req), ttl: VIEW_SECONDS }) });
});
