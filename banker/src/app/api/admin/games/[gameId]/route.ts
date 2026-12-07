import type { AdminGameResponse } from '@/lib/admin-types';
import { getGameRow } from '@/server/admin';
import { buildAdminBanks } from '@/server/admin-views';
import { json, withAdmin } from '@/server/http';
import { loadBank, loadGame } from '@/server/persistence';
import { NotFoundError } from '@/server/service';

export const dynamic = 'force-dynamic';

/** Панель игры: сама игра, параметры и таблица всех банков (те же цифры, что видят команды). */
export const GET = withAdmin(async ({ sql, params }) => {
  const game = await getGameRow(sql, params.gameId);
  if (!game) throw new NotFoundError('Игра не найдена.');
  const ctx = await loadGame(sql, params.gameId);
  const ids = await sql`select id from banker.banks where game_id = ${params.gameId} order by name, id`;
  const banks = [];
  for (const r of ids) banks.push(await loadBank(sql, r.id as string));
  return json({ game: { ...game, options: ctx.options }, banks: buildAdminBanks(banks, ctx) } satisfies AdminGameResponse);
});
