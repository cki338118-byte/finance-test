import { assertGame } from '@/server/admin';
import { parseCloseDay } from '@/server/admin-inputs';
import { json, parsedBody, withAdmin } from '@/server/http';
import { closeDay } from '@/server/service';

export const dynamic = 'force-dynamic';

/** Закрыть текущий день. Нужен номер дня, который видит преподаватель: двойное нажатие не закроет второй день. */
export const POST = withAdmin(async ({ req, sql, params }) => {
  await assertGame(sql, params.gameId);
  const body = await parsedBody(req, parseCloseDay);
  if (!body.ok) return body.response;
  const r = await closeDay(sql, params.gameId, body.value.expectedDay);
  return json({ closedDay: r.closedDay, currentDay: r.closedDay + 1 });
});
