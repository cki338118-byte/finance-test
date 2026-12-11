import { json, withBank } from '@/server/http';
import { loadState } from '@/server/queries';
import { buildFinance } from '@/server/views';

export const dynamic = 'force-dynamic';

export const GET = withBank(async ({ bankId, gameId, sql }) => {
  const { bank, ctx } = await loadState(sql, bankId, gameId);
  const names = new Map((await sql`select id, name from banker.banks where game_id = ${gameId}`).map((r) => [r.id as string, r.name as string]));
  return json(buildFinance(bank, ctx, names));
});
