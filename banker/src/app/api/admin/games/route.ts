import type { AdminGamesResponse, CreatedGameResponse } from '@/lib/admin-types';
import { createGameWithTeams, listGames } from '@/server/admin';
import { parseNewGame } from '@/server/admin-inputs';
import { json, parsedBody, withAdmin } from '@/server/http';

export const dynamic = 'force-dynamic';

/** Список игр, свежие сверху. */
export const GET = withAdmin(async ({ sql }) => json({ games: await listGames(sql) } satisfies AdminGamesResponse));

/** Создать игру с командами. Пароли команд возвращаются один раз. */
export const POST = withAdmin(async ({ req, sql }) => {
  const body = await parsedBody(req, parseNewGame);
  if (!body.ok) return body.response;
  return json(await createGameWithTeams(sql, body.value) satisfies CreatedGameResponse, 201);
});
