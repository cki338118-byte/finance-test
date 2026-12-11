import { assertGame } from '@/server/admin';
import { json, withAdmin } from '@/server/http';
import { verifyRoundBalance } from '@/server/service';

export const dynamic = 'force-dynamic';

/** Проверка баланса всех банков: «Активы = Обязательства + Капитал» и сверка сделок с проводками. */
export const POST = withAdmin(async ({ sql, params }) => {
  await assertGame(sql, params.gameId);
  const report = await verifyRoundBalance(sql, params.gameId);
  return json({ ok: report.ok, banks: report.banks });
});
