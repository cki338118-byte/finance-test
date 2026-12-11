import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { initThemeScript } from '@/lib/client/theme';
import './globals.css';

export const metadata: Metadata = {
  title: 'Банкир — симулятор управления банком',
  description: 'Учебная игра: управляйте банком, а сайт сам посчитает проценты, платежи, нормативы и риски.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ru" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: initThemeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
