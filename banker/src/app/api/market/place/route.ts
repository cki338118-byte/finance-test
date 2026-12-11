import { blockedResponse, json, parsedBody, withBank } from '@/server/http';
import { parseOrderInput } from '@/server/inputs';
import { placeOrder } from '@/server/service';

export const dynamic = 'force-dynamic';

export const POST = withBank(async ({ req, bankId, sql }) => {
  const body = await parsedBody(req, parseOrderInput);
  if (!body.ok) return body.response;
  const r = await placeOrder(sql, { bankId, ...body.value });
  return 'blockers' in r ? blockedResponse(r.blockers) : json({ orderId: r.orderId });
}, { write: true });
