import { json, withBank } from '@/server/http';
import { listRatingRows } from '@/server/queries';
import { buildRating } from '@/server/views';

export const dynamic = 'force-dynamic';

export const GET = withBank(async ({ bankId, gameId, sql }) => json(buildRating(await listRatingRows(sql, gameId), bankId)));
