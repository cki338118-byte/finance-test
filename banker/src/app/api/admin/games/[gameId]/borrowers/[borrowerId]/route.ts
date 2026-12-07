import { updateBorrower } from '@/server/admin';
import { parseBorrowerPatch } from '@/server/admin-inputs';
import { json, parsedBody, withAdmin } from '@/server/http';

export const dynamic = 'force-dynamic';

/** Профиль заёмщика: рейтинг, спрос и максимальная ставка. Действует на новые кредиты. */
export const PATCH = withAdmin(async ({ req, sql, params }) => {
  const body = await parsedBody(req, parseBorrowerPatch);
  if (!body.ok) return body.response;
  await updateBorrower(sql, params.gameId, params.borrowerId, body.value, 'admin');
  return json({ ok: true });
});
