import { sessionCookie } from '@/server/auth';
import { isHttps, json } from '@/server/http';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie(null, { secure: isHttps(req) }) });
}
