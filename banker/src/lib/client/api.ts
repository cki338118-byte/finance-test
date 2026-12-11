/** Клиент API для браузера: единый разбор ошибок, переход на вход при 401, ключи идемпотентности. */

export interface BlockerInfo { code: string; message: string }

export class ApiFailure extends Error {
  constructor(public status: number, public code: string, message: string, public blockers?: BlockerInfo[], public body?: unknown) {
    super(message);
    this.name = 'ApiFailure';
  }
}

const defaultUnauthorized = (): void => {
  if (typeof window !== 'undefined' && window.location.pathname !== '/') window.location.assign('/');
};
let onUnauthorized: () => void = defaultUnauthorized;

/** Для тестов и нестандартных страниц; null возвращает переход на вход по умолчанию. */
export function setUnauthorizedHandler(h: (() => void) | null): void {
  onUnauthorized = h ?? defaultUnauthorized;
}

const NETWORK_MESSAGE = 'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.';
const GENERIC_MESSAGE = 'Что-то пошло не так. Попробуйте ещё раз.';
const TIMEOUT_MESSAGE = 'Сервер долго не отвечает. Попробуйте ещё раз: операция не будет проведена дважды.';
/** Запрос дольше этого прерывается: зависшее соединение не должно оставлять страницу в вечной загрузке. */
const TIMEOUT_MS = 20_000;

export async function api<T>(path: string, init: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown } = {}): Promise<T> {
  const method = init.method ?? 'GET';
  let res: Response;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    res = await fetch(path, {
      signal: ctrl.signal,
      method,
      credentials: 'same-origin',
      headers: method !== 'GET' ? { 'content-type': 'application/json' } : {},
      body: method !== 'GET' ? JSON.stringify(init.body ?? {}) : undefined,
    });
  } catch {
    clearTimeout(timer);
    if (ctrl.signal.aborted) throw new ApiFailure(0, 'timeout', TIMEOUT_MESSAGE);
    throw new ApiFailure(0, 'network', NETWORK_MESSAGE);
  }
  let text: string;
  try {
    text = await res.text();
  } catch {
    throw new ApiFailure(0, ctrl.signal.aborted ? 'timeout' : 'network', ctrl.signal.aborted ? TIMEOUT_MESSAGE : NETWORK_MESSAGE);
  } finally {
    clearTimeout(timer);
  }
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* не JSON: страница ошибки прокси */ }
  if (res.ok) {
    if (data === null) throw new ApiFailure(res.status, 'bad_response', GENERIC_MESSAGE);
    return data as T;
  }
  const body = (data ?? {}) as { error?: { code?: string; message?: string }; blockers?: BlockerInfo[] };
  const message = typeof body.error?.message === 'string' ? body.error.message : GENERIC_MESSAGE;
  if (res.status === 401) onUnauthorized();
  throw new ApiFailure(res.status, body.error?.code ?? 'error', message, Array.isArray(body.blockers) ? body.blockers : undefined, data);
}

/** Новый ключ идемпотентности: на каждое осознанное действие игрока — один ключ, повторы запроса его не меняют. */
export function newKey(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return 'k' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
