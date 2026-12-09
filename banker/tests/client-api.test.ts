import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ApiFailure, api, newKey, setUnauthorizedHandler } from '../src/lib/client/api';

const reply = (status: number, body: unknown) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Ждёт, что запрос завершится ошибкой, и возвращает её. */
const fails = (p: Promise<unknown>): Promise<ApiFailure> =>
  p.then(() => { throw new Error('ожидалась ошибка запроса'); }, (e: unknown) => e as ApiFailure);

describe('клиент API', () => {
  const fetchMock = vi.fn();
  beforeEach(() => { vi.stubGlobal('fetch', fetchMock); fetchMock.mockReset(); });
  afterEach(() => { vi.unstubAllGlobals(); setUnauthorizedHandler(null); });

  test('успешный ответ возвращает разобранный JSON; POST отправляет JSON и cookie', async () => {
    fetchMock.mockResolvedValue(reply(200, { ok: 1 }));
    expect(await api<{ ok: number }>('/api/x', { method: 'POST', body: { a: 1 } })).toEqual({ ok: 1 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/x');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(init.headers['content-type']).toBe('application/json');
    expect(init.body).toBe('{"a":1}');
  });

  test('зависший запрос прерывается через 20 секунд: понятная ошибка со статусом 0, а не вечная загрузка', async () => {
    vi.useFakeTimers();
    try {
      // сервер не отвечает вовсе: fetch завершается только когда его прерывают
      fetchMock.mockImplementation((_url: string, init: RequestInit) => new Promise((_ok, no) => {
        init.signal?.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError')));
      }));
      const pending = fails(api('/api/bank/overview'));
      await vi.advanceTimersByTimeAsync(19_000);
      let done = false; void pending.then(() => { done = true; });
      await vi.advanceTimersByTimeAsync(0);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1_500);
      const err = await pending;
      expect(err).toBeInstanceOf(ApiFailure);
      expect(err.status).toBe(0);
      expect(err.code).toBe('timeout');
      expect(err.message).toMatch(/долго не отвечает/);
    } finally {
      vi.useRealTimers();
    }
  });

  test('GET без тела и без заголовка content-type', async () => {
    fetchMock.mockResolvedValue(reply(200, {}));
    await api('/api/y');
    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
  });

  test('ошибка сервера превращается в ApiFailure с кодом, текстом и причинами отказа', async () => {
    fetchMock.mockResolvedValue(reply(422, { error: { code: 'daily_limit', message: 'Сегодня можно привлечь ещё не больше 100 млрд сумов.' }, blockers: [{ code: 'daily_limit', message: 'Сегодня можно привлечь ещё не больше 100 млрд сумов.' }] }));
    const err = await fails(api('/api/commit', { method: 'POST', body: {} }));
    expect(err).toBeInstanceOf(ApiFailure);
    expect(err.status).toBe(422);
    expect(err.code).toBe('daily_limit');
    expect(err.message).toContain('Сегодня можно привлечь');
    expect(err.blockers).toHaveLength(1);
  });

  test('сеть недоступна — понятное сообщение, код network', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const err = await fails(api('/api/x'));
    expect(err).toBeInstanceOf(ApiFailure);
    expect(err.code).toBe('network');
    expect(err.message).toMatch(/связи|интернет/i);
  });

  test('ответ не JSON (страница ошибки прокси) — тоже понятная ошибка, а не падение разбора', async () => {
    fetchMock.mockResolvedValue(reply(502, '<html>Bad gateway</html>'));
    const err = await fails(api('/api/x'));
    expect(err).toBeInstanceOf(ApiFailure);
    expect(err.status).toBe(502);
    expect(err.message).toMatch(/[А-Яа-я]/);
    expect(err.message).not.toContain('<html>');
  });

  test('401 вызывает переход на вход один раз и тоже бросает ошибку', async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    fetchMock.mockResolvedValue(reply(401, { error: { code: 'unauthorized', message: 'Войдите в систему, чтобы продолжить.' } }));
    const err = await fails(api('/api/me'));
    expect(err.status).toBe(401);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  test('ключи идемпотентности: уникальные и подходят под серверную проверку', () => {
    const keys = new Set(Array.from({ length: 200 }, () => newKey()));
    expect(keys.size).toBe(200);
    for (const k of keys) expect(k).toMatch(/^[A-Za-z0-9_-]{8,100}$/);
  });

  test('ключ создаётся и без crypto.randomUUID (обычный http в локальной сети)', () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) });
    try {
      const a = newKey();
      expect(a).toMatch(/^[A-Za-z0-9_-]{8,100}$/);
      expect(newKey()).not.toBe(a);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
