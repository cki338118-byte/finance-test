import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { LoginForm } from '@/components/LoginForm';
import { isSessionCurrent, readSessionToken, verifySession } from '@/server/auth';
import { getSecret, getSql } from '@/server/runtime';

export const dynamic = 'force-dynamic';

/** Страница входа. Уже вошедшую команду сразу отправляем в банк. */
export default async function Home() {
  const token = readSessionToken((await headers()).get('cookie'));
  const session = token ? await verifySession(token, getSecret()) : null;
  // сессия с верной подписью, но устаревшая (пароль команды сменили), не считается входом: иначе страницы бесконечно отправляли бы друг друга
  if (session && (await isSessionCurrent(getSql(), session))) redirect('/bank');
  return (
    <main className="page narrow stack">
      <div>
        <h1>Банкир</h1>
        <p className="muted">Управляйте банком: сайт сам считает проценты, платежи, нормативы и риски.</p>
      </div>
      <LoginForm />
    </main>
  );
}
