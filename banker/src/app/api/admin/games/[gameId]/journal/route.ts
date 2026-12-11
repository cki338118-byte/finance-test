import { queryJournal } from '@/server/admin';
import { parseJournalQuery } from '@/server/admin-inputs';
import { fail, json, withAdmin } from '@/server/http';

export const dynamic = 'force-dynamic';

/**
 * Журнал проводок игры: фильтры по банку, группе, дням и тексту; страницы по курсору `before`.
 * Только чтение: журнал ничего не меняет.
 */
export const GET = withAdmin(async ({ req, sql, params }) => {
  const filter = parseJournalQuery(new URL(req.url).searchParams);
  if (!filter.ok) return fail(400, 'bad_input', filter.message);
  return json(await queryJournal(sql, params.gameId, filter.value));
});
