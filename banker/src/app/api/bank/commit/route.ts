import { blockedResponse, json, parsedBody, withBank } from '@/server/http';
import { parseCommitInput } from '@/server/inputs';
import { commitOp } from '@/server/service';

export const dynamic = 'force-dynamic';

/** Подтверждение: одна транзакция, повтор с тем же ключом возвращает прежний результат, смена условий — 409. */
export const POST = withBank(async ({ req, bankId, sql }) => {
  const body = await parsedBody(req, parseCommitInput);
  if (!body.ok) return body.response;
  const r = await commitOp(sql, { bankId, ...body.value });
  return r.status === 'rejected' ? blockedResponse(r.blockers) : json({ status: r.status, preview: r.preview });
}, { write: true });
