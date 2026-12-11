import { getSettings, updateSettings } from '@/server/admin';
import { parseSettingsChanges } from '@/server/admin-inputs';
import { fail, json, parsedBody, withAdmin } from '@/server/http';

export const dynamic = 'force-dynamic';

/** Все настройки игры со значениями, заёмщики, параметры, курс и журнал изменений. */
export const GET = withAdmin(async ({ sql, params }) => json(await getSettings(sql, params.gameId)));

/** Сохранить пакет изменений «всё или ничего». Действует на новые операции; в журнал пишутся день и автор. */
export const PATCH = withAdmin(async ({ req, sql, params }) => {
  const body = await parsedBody(req, parseSettingsChanges);
  if (!body.ok) return body.response;
  const r = await updateSettings(sql, params.gameId, body.value.changes, 'admin');
  if ('errors' in r) return fail(400, 'bad_settings', 'Не удалось сохранить: исправьте отмеченные поля, ничего не изменено.', { errors: r.errors });
  return json({ applied: r.applied });
});
