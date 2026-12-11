'use client';

import { useState, type ReactNode } from 'react';

export interface PasswordRow { name: string; password: string }

/**
 * Пароли команд. Показываются один раз: на сервере хранятся только хэши, поэтому после закрытия карточки или
 * обновления страницы их можно лишь заменить новыми. Можно скопировать всё сразу или распечатать.
 */
export function PasswordsCard({ title, rows, onClose, children }: { title: string; rows: PasswordRow[]; onClose: () => void; children?: ReactNode }) {
  const [copy, setCopy] = useState<'idle' | 'ok' | 'failed'>('idle');

  async function copyAll() {
    const text = rows.map((r) => `${r.name}: ${r.password}`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopy('ok');
    } catch {
      setCopy('failed');
    }
  }

  return (
    <section className="card stack passwords" data-testid="passwords" aria-labelledby="passwords-title">
      <h2 id="passwords-title">{title}</h2>
      <div className="alert warn" role="note">
        Пароли показываются один раз: сохраните или распечатайте их сейчас. Потом их можно будет только заменить новыми.
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th scope="col">Команда</th><th scope="col">Пароль</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.name}>
                <td>{r.name}</td>
                <td><code className="password">{r.password}</code></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row no-print">
        <button type="button" className="btn primary" onClick={copyAll}>Скопировать всё</button>
        <button type="button" className="btn" onClick={() => window.print()}>Печать</button>
        <button type="button" className="btn" onClick={onClose}>Скрыть пароли</button>
        {copy === 'ok' && <span role="status" className="muted">Скопировано</span>}
        {copy === 'failed' && <span role="status" className="muted">Не удалось скопировать: выделите пароли мышью и скопируйте вручную.</span>}
      </div>
      {children}
    </section>
  );
}
