import { json, withAdmin } from '@/server/http';

export const dynamic = 'force-dynamic';

/** Проверка, что администратор вошёл. */
export const GET = withAdmin(async () => json({ ok: true }));
