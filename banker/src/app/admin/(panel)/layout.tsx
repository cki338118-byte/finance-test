import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { AdminShell } from '@/components/admin/AdminShell';
import { readAdminToken, verifyAdminSession } from '@/server/auth';
import { getSecret } from '@/server/runtime';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Панель преподавателя · Банкир', robots: { index: false, follow: false } };

/** Все страницы панели: без действующего входа администратора сразу на страницу входа (группа `(panel)` не меняет адреса). */
export default async function PanelLayout({ children }: { children: ReactNode }) {
  const token = readAdminToken((await headers()).get('cookie'));
  if (!token || !(await verifyAdminSession(token, getSecret()))) redirect('/admin/login');
  return <AdminShell>{children}</AdminShell>;
}
