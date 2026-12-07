import { fail, json, withBank } from '@/server/http';
import { loadState } from '@/server/queries';
import { buildHistory } from '@/server/views';

export const dynamic = 'force-dynamic';

export const GET = withBank(async ({ req, bankId, gameId, sql }) => {
  const raw = new URL(req.url).searchParams.get('limit');
  if (raw !== null && !/^\d{1,4}$/.test(raw)) return fail(400, 'bad_limit', 'Количество записей должно быть целым числом от 1 до 200.');
  const limit = raw === null ? 50 : Number(raw);
  if (limit < 1 || limit > 200) return fail(400, 'bad_limit', 'Количество записей должно быть целым числом от 1 до 200.');
  const { bank, ctx } = await loadState(sql, bankId, gameId);
  return json(buildHistory(bank, ctx, limit));
});
