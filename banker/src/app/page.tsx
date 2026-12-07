import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { LoginForm } from '@/components/LoginForm';
import { readSessionToken, verifySession } from '@/server/auth';
import { getSecret } from '@/server/runtime';

export const dynamic = 'force-dynamic';

/** Страница входа. Уже вошедшую команду сразу отправляем в банк. */
export default async function Home() {
  const token = readSessionToken((await headers()).get('cookie'));
  if (token && (await verifySession(token, getSecret()))) redirect('/bank');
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
