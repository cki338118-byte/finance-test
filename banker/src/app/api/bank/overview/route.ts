import { json, withBank } from '@/server/http';
import { loadState } from '@/server/queries';
import { listNews } from '@/server/service';
import { buildOverview } from '@/server/views';

export const dynamic = 'force-dynamic';

export const GET = withBank(async ({ bankId, gameId, sql }) => {
  const { bank, ctx } = await loadState(sql, bankId, gameId);
  const news = (await listNews(sql, bankId)).slice(-5).reverse().map((n) => ({ id: n.id, day: n.day, kind: n.kind, text: n.text }));
  return json({ ...buildOverview(bank, ctx), news });
});
