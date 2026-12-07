import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { Shell } from '@/components/Shell';
import { readSessionToken, verifySession } from '@/server/auth';
import { getSecret } from '@/server/runtime';

export const dynamic = 'force-dynamic';

/** Все страницы игрока: без действующего входа сразу на страницу входа. */
export default async function BankLayout({ children }: { children: ReactNode }) {
  const token = readSessionToken((await headers()).get('cookie'));
  if (!token || !(await verifySession(token, getSecret()))) redirect('/');
  return <Shell>{children}</Shell>;
}
