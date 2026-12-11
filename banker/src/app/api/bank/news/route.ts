import { fail, json, withBank } from '@/server/http';
import { listNews } from '@/server/service';

export const dynamic = 'force-dynamic';

export const GET = withBank(async ({ req, bankId, sql }) => {
  const raw = new URL(req.url).searchParams.get('since');
  if (raw !== null && !/^\d{1,15}$/.test(raw)) return fail(400, 'bad_since', 'Номер новости должен быть целым числом.');
  const rows = await listNews(sql, bankId, raw === null ? 0 : Number(raw));
  // новые сверху, не больше сотни: лента на экране короткая
  return json({ items: rows.slice(-100).reverse().map((n) => ({ id: n.id, day: n.day, kind: n.kind, text: n.text })) });
});
