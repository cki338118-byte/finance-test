import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { Shell } from '@/components/Shell';
import { isSessionCurrent, readSessionToken, verifySession } from '@/server/auth';
import { getSecret, getSql } from '@/server/runtime';

export const dynamic = 'force-dynamic';

/** Все страницы игрока: без действующего входа сразу на страницу входа. */
export default async function BankLayout({ children }: { children: ReactNode }) {
  const token = readSessionToken((await headers()).get('cookie'));
  const session = token ? await verifySession(token, getSecret()) : null;
  if (!session || !(await isSessionCurrent(getSql(), session))) redirect('/');
  return <Shell>{children}</Shell>;
}
