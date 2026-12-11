import { assertGame, setLessonEnd } from '@/server/admin';
import { parseLessonTimer } from '@/server/admin-inputs';
import { json, parsedBody, withAdmin } from '@/server/http';

export const dynamic = 'force-dynamic';

/** Таймер занятия: минуты до конца (1–240) или null, чтобы убрать. Игроки видят оставшееся время в шапке. */
export const POST = withAdmin(async ({ req, sql, params }) => {
  await assertGame(sql, params.gameId);
  const body = await parsedBody(req, parseLessonTimer);
  if (!body.ok) return body.response;
  await setLessonEnd(sql, params.gameId, body.value.minutes);
  return json({ ok: true });
});
