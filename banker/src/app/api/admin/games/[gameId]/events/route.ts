import { listEvents, loadEventContext } from '@/server/admin';
import { parseEventInput } from '@/server/admin-inputs';
import { json, parsedBody, withAdmin } from '@/server/http';
import { triggerEvent } from '@/server/service';

export const dynamic = 'force-dynamic';

/** Проведённые события игры (новые сверху) с понятными описаниями. */
export const GET = withAdmin(async ({ sql, params }) => json({ events: await listEvents(sql, params.gameId) }));

/**
 * Применить событие ко всем выбранным банкам. Это действие преподавателя, а не идемпотентная операция:
 * два одинаковых запроса — два события. Ответ: сколько новостей получили игроки.
 */
export const POST = withAdmin(async ({ req, sql, params }) => {
  const known = await loadEventContext(sql, params.gameId);
  const body = await parsedBody(req, (j) => parseEventInput(j, known));
  if (!body.ok) return body.response;
  const { newsCount } = await triggerEvent(sql, params.gameId, body.value);
  return json({ newsCount }, 201);
});
