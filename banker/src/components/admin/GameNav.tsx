import Link from 'next/link';

export type GameSection = 'panel' | 'settings' | 'events' | 'journal';

const ITEMS: { key: GameSection; label: string; href: (id: string) => string }[] = [
  { key: 'panel', label: 'Панель', href: (id) => `/admin/games/${id}` },
  { key: 'settings', label: 'Настройки', href: (id) => `/admin/games/${id}/settings` },
  { key: 'events', label: 'События', href: (id) => `/admin/games/${id}/events` },
  { key: 'journal', label: 'Журнал', href: (id) => `/admin/games/${id}/journal` },
];

/** Разделы одной игры: панель, настройки, события, журнал. */
export function GameNav({ gameId, current }: { gameId: string; current: GameSection }) {
  return (
    <nav className="subnav no-print" aria-label="Разделы игры">
      {ITEMS.map((i) => (
        <Link key={i.key} href={i.href(gameId)} aria-current={i.key === current ? 'page' : undefined} className={i.key === current ? 'active' : undefined}>{i.label}</Link>
      ))}
    </nav>
  );
}
