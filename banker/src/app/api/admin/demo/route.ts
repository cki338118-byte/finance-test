import type { CreatedDemoResponse } from '@/lib/admin-types';
import { parseDemoInput } from '@/server/admin-inputs';
import { createDemoGame } from '@/server/demo';
import { json, parsedBody, withAdmin } from '@/server/http';

export const dynamic = 'force-dynamic';
/** Сценарий занимает ~3 с рядом с базой и ~30 с на хостинге (измерено на Vercel + Supabase); запас — на медленную базу. */
export const maxDuration = 120;

/**
 * «Создать демо-игру»: пять банков с разными стратегиями играют по сценарию до 12-го дня, игра остаётся идущей.
 * Каждое нажатие создаёт новую игру (не идемпотентно), пароли команд возвращаются один раз.
 */
export const POST = withAdmin(async ({ req, sql }) => {
  const body = await parsedBody(req, parseDemoInput);
  if (!body.ok) return body.response;
  const demo = await createDemoGame(sql);
  if (demo.skipped.length) console.error('[banker] демо-сценарий: движок отклонил действия:', demo.skipped);
  return json({ gameId: demo.gameId, stoppedAtDay: demo.stoppedAtDay, teams: demo.teams, skipped: demo.skipped } satisfies CreatedDemoResponse, 201);
});
