import { json, parsedBody, withBank } from '@/server/http';
import { parsePreviewInput } from '@/server/inputs';
import { previewOp } from '@/server/service';

export const dynamic = 'force-dynamic';

/** Предпросмотр: ничего не пишет. Отказ движка — обычный ответ с ok:false и причинами (игрок ещё вводит сумму). */
export const POST = withBank(async ({ req, bankId, sql }) => {
  const body = await parsedBody(req, parsePreviewInput);
  if (!body.ok) return body.response;
  return json(await previewOp(sql, bankId, body.value.input));
});
