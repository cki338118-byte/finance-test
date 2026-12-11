import { blockedResponse, json, parsedBody, withBank } from '@/server/http';
import { parseTakeInput } from '@/server/inputs';
import { takeOrder } from '@/server/service';

export const dynamic = 'force-dynamic';

export const POST = withBank(async ({ req, bankId, sql }) => {
  const body = await parsedBody(req, parseTakeInput);
  if (!body.ok) return body.response;
  const r = await takeOrder(sql, { bankId, ...body.value });
  return 'blockers' in r ? blockedResponse(r.blockers) : json({ status: r.status });
}, { write: true });
