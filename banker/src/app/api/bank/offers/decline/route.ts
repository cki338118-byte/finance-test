import { blockedResponse, json, parsedBody, withBank } from '@/server/http';
import { parseDeclineInput } from '@/server/inputs';
import { declineOfferFor } from '@/server/service';

export const dynamic = 'force-dynamic';

/** Отклонить предложение крупного вкладчика. Чужое и несуществующее предложение отвечают одинаково: «Такого предложения нет». */
export const POST = withBank(async ({ req, bankId, sql }) => {
  const body = await parsedBody(req, parseDeclineInput);
  if (!body.ok) return body.response;
  const r = await declineOfferFor(sql, { bankId, offerId: body.value.offerId });
  return 'blockers' in r ? blockedResponse(r.blockers) : json({ status: r.status });
}, { write: true });
