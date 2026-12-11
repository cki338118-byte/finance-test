import { json, withBank } from '@/server/http';
import { loadState } from '@/server/queries';
import { listOrders } from '@/server/service';
import { buildMarket } from '@/server/views';

export const dynamic = 'force-dynamic';

export const GET = withBank(async ({ bankId, gameId, sql }) => {
  const [{ bank, ctx }, orders] = await Promise.all([loadState(sql, bankId, gameId), listOrders(sql, gameId)]);
  return json(buildMarket(orders, bank, ctx));
});
