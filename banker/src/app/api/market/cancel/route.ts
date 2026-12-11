import { json, parsedBody, withBank } from '@/server/http';
import { parseCancelInput } from '@/server/inputs';
import { cancelOrder } from '@/server/service';

export const dynamic = 'force-dynamic';

/** Снять можно только свою заявку; чужая и несуществующая одинаково отвечают 404. */
export const POST = withBank(async ({ req, bankId, sql }) => {
  const body = await parsedBody(req, parseCancelInput);
  if (!body.ok) return body.response;
  await cancelOrder(sql, { bankId, orderId: body.value.orderId });
  return json({ ok: true });
}, { write: true });
