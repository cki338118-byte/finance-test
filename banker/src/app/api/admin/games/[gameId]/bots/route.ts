import { addBot } from '@/server/admin';
import { parseBotInput } from '@/server/admin-inputs';
import { json, parsedBody, withAdmin } from '@/server/http';

export const dynamic = 'force-dynamic';

/** Добавить бота в игру-черновик (не больше одного на игру). Входа в бота нет, пароль не выдаётся. */
export const POST = withAdmin(async ({ req, sql, params }) => {
  const body = await parsedBody(req, parseBotInput);
  if (!body.ok) return body.response;
  return json(await addBot(sql, params.gameId, body.value.style), 201);
});
