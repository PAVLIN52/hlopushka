import { afterEach, describe, expect, it, vi } from 'vitest';

import { API_URL, ApiRequestError, api, refreshSession } from './api-client';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('api-client', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('обновляет сессию и повторяет GET /auth/me при 401', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ code: 'UNAUTHORIZED', message: 'Нужен вход' }, 401))
      .mockResolvedValueOnce(jsonResponse({ ok: true }, 200))
      .mockResolvedValueOnce(jsonResponse({ user: { id: 'u1', email: 'a@b.c', name: 'Анна' } }, 200));

    const result = await api.get<{ user: { id: string } }>('/auth/me');

    expect(result.user.id).toBe('u1');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${API_URL}/auth/me`);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(`${API_URL}/auth/refresh`);
    expect(fetchMock.mock.calls[2]?.[0]).toBe(`${API_URL}/auth/me`);
  });

  it.each(['/auth/login', '/auth/register', '/auth/refresh', '/auth/logout'])(
    'не запускает refresh при 401 на %s',
    async (path) => {
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(jsonResponse({ code: 'INVALID_CREDENTIALS', message: 'Ошибка' }, 401));

      await expect(api.post(path, {})).rejects.toBeInstanceOf(ApiRequestError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]?.[0]).toBe(`${API_URL}${path}`);
    },
  );

  it('дедуплицирует параллельные вызовы refreshSession в один запрос', async () => {
    let resolveFetch!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(pending);

    const first = refreshSession();
    const second = refreshSession();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${API_URL}/auth/refresh`);

    resolveFetch(jsonResponse({ ok: true }, 200));

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
  });

  it('бросает ApiRequestError(401), если /auth/refresh завершился ошибкой', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ code: 'UNAUTHORIZED', message: 'Сессия истекла' }, 401))
      .mockResolvedValueOnce(jsonResponse({ code: 'REFRESH_INVALID', message: 'Нет' }, 401));

    await expect(api.get('/auth/me')).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
