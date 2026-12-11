import { addTeam } from '@/server/admin';
import { parseTeamInput } from '@/server/admin-inputs';
import { json, parsedBody, withAdmin } from '@/server/http';

export const dynamic = 'force-dynamic';

/** Добавить команду в игру-черновик; пароль возвращается один раз. */
export const POST = withAdmin(async ({ req, sql, params }) => {
  const body = await parsedBody(req, parseTeamInput);
  if (!body.ok) return body.response;
  return json(await addTeam(sql, params.gameId, body.value.name), 201);
});
