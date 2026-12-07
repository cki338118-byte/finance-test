import { assertGame, setGameOptions } from '@/server/admin';
import { parseOptionsPatch } from '@/server/admin-inputs';
import { json, parsedBody, withAdmin } from '@/server/http';

export const dynamic = 'force-dynamic';

/** Параметры игры: случайные дефолты, автопроверки регулятора, показ рейтинга игрокам. Возвращает итоговые значения. */
export const POST = withAdmin(async ({ req, sql, params }) => {
  await assertGame(sql, params.gameId);
  const body = await parsedBody(req, parseOptionsPatch);
  if (!body.ok) return body.response;
  return json(await setGameOptions(sql, params.gameId, body.value));
});
