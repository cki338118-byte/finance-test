import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { AdminLoginForm } from '@/components/admin/AdminLoginForm';
import { adminConfigured, readAdminToken, verifyAdminSession } from '@/server/auth';
import { getSecret } from '@/server/runtime';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Панель преподавателя — вход · Банкир', robots: { index: false, follow: false } };

/** Вход преподавателя. Если пароль администратора не задан на сервере, об этом сказано сразу, а не после неудачной попытки. */
export default async function AdminLoginPage() {
  const token = readAdminToken((await headers()).get('cookie'));
  if (token && (await verifyAdminSession(token, getSecret()))) redirect('/admin');
  return (
    <main className="page narrow stack">
      <div>
        <h1>Панель преподавателя</h1>
        <p className="muted">Здесь вы создаёте игру, ведёте занятие и смотрите, как справляются команды.</p>
      </div>
      {!adminConfigured() && (
        <div className="alert warn" role="note" data-testid="not-configured">
          Вход администратора не настроен. Задайте переменную окружения ADMIN_PASSWORD (не короче 8 знаков) в настройках сайта и перезапустите его.
        </div>
      )}
      <AdminLoginForm />
    </main>
  );
}
