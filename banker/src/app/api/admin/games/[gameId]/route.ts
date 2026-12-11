import type { AdminGameResponse } from '@/lib/admin-types';
import { deleteGame, getGameRow } from '@/server/admin';
import { parseDeleteGame } from '@/server/admin-inputs';
import { buildAdminBanks } from '@/server/admin-views';
import { BOT_STYLES, isBotStyle, type BotStyle } from '@/server/bot';
import { json, parsedBody, withAdmin } from '@/server/http';
import { loadBank, loadGame } from '@/server/persistence';
import { NotFoundError } from '@/server/service';

export const dynamic = 'force-dynamic';

/** Панель игры: сама игра, параметры и таблица всех банков (те же цифры, что видят команды). */
export const GET = withAdmin(async ({ sql, params }) => {
  const game = await getGameRow(sql, params.gameId);
  if (!game) throw new NotFoundError('Игра не найдена.');
  const ctx = await loadGame(sql, params.gameId);
  const ids = await sql`select id, is_bot, bot_style from banker.banks where game_id = ${params.gameId} order by name, id`;
  const banks = await Promise.all(ids.map((r) => loadBank(sql, r.id as string))); // банки — разом
  const rows = buildAdminBanks(banks, ctx).map((row, i) => (isBotStyle(ids[i].bot_style) && ids[i].is_bot
    ? { ...row, bot: { style: ids[i].bot_style as BotStyle, title: BOT_STYLES[ids[i].bot_style as BotStyle].title } }
    : row));
  return json({ game: { ...game, options: ctx.options }, banks: rows } satisfies AdminGameResponse);
});

/** Удалить игру целиком (необратимо). В теле — название игры ещё раз: {"confirmName": "…"}. */
export const DELETE = withAdmin(async ({ req, sql, params }) => {
  const body = await parsedBody(req, parseDeleteGame);
  if (!body.ok) return body.response;
  await deleteGame(sql, params.gameId, body.value.confirmName);
  return json({ deleted: true });
});
