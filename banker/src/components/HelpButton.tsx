'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { GLOSSARY } from '@/lib/glossary';

/** Кнопка «Что это значит?»: открывает короткое пояснение из словаря; закрывается повторным нажатием или клавишей Esc. */
export function HelpButton({ term, label = 'Что это значит?' }: { term: string; label?: string }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const entry = GLOSSARY[term];
  if (!entry) return null;
  return (
    <div className="help">
      <button ref={button} type="button" className="btn link" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => setOpen((o) => !o)}>
        {label}
      </button>
      {open && (
        <div id={panelId} data-testid="help-panel" className="help-panel" role="note">
          <strong>{entry.title}</strong>
          <p>{entry.text}</p>
        </div>
      )}
    </div>
  );
}
