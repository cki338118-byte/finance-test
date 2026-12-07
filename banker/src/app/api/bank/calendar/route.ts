import { fail, json, withBank } from '@/server/http';
import { loadState } from '@/server/queries';
import { buildCalendar, type CalendarMode } from '@/server/views';

export const dynamic = 'force-dynamic';

const MODES: CalendarMode[] = ['day', 'week', 'month', 'game'];

export const GET = withBank(async ({ req, bankId, gameId, sql }) => {
  const q = new URL(req.url).searchParams;
  const mode = (q.get('mode') ?? 'month') as CalendarMode;
  if (!MODES.includes(mode)) return fail(400, 'bad_mode', 'Выберите режим календаря: день, неделя, месяц или вся игра.');
  const raw = q.get('anchor');
  if (raw !== null && !/^\d{1,6}$/.test(raw)) return fail(400, 'bad_anchor', 'День календаря должен быть целым числом больше нуля.');
  const { bank, ctx } = await loadState(sql, bankId, gameId);
  const anchor = raw === null ? undefined : Number(raw);
  if (anchor !== undefined && (anchor < 1 || anchor > ctx.totalDays + ctx.config.daysInMonth)) {
    return fail(400, 'bad_anchor', `Такого дня нет в игре: выберите день от 1 до ${ctx.totalDays + ctx.config.daysInMonth}.`);
  }
  return json(buildCalendar(bank, ctx, mode, anchor));
});
