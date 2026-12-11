import { notFound } from 'next/navigation';
import { Demo } from './Demo';

export const dynamic = 'force-dynamic';

/** Страница для проверки общих компонентов в браузере. Открыта только при BANKER_DEV_PAGES=1; на боевом сайте её нет. */
export default function ComponentsPage() {
  if (process.env.BANKER_DEV_PAGES !== '1') notFound();
  return <Demo />;
}
