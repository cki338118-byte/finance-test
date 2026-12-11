import { advanceBatch, assertGame } from '@/server/admin';
import { parseAdvance } from '@/server/admin-inputs';
import { json, parsedBody, withAdmin } from '@/server/http';

export const dynamic = 'force-dynamic';

/** «Перейти к дню N»: за один вызов закрывается не больше трёх дней; пока `done` не `true`, вызов нужно повторять. */
export const POST = withAdmin(async ({ req, sql, params }) => {
  await assertGame(sql, params.gameId);
  const body = await parsedBody(req, parseAdvance);
  if (!body.ok) return body.response;
  return json(await advanceBatch(sql, params.gameId, body.value.targetDay, 3));
});
