import { json, withBank } from '@/server/http';
import { loadState } from '@/server/queries';
import { buildLoanOptions } from '@/server/views';

export const dynamic = 'force-dynamic';

export const GET = withBank(async ({ bankId, gameId, sql }) => {
  const { bank, ctx } = await loadState(sql, bankId, gameId);
  return json(buildLoanOptions(bank, ctx));
});
