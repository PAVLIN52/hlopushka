import type { NextFunction, Request, Response } from 'express';

import { createCsrfProtectionMiddleware } from './http-app.config';

interface IMockRequestOptions {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
}

function runMiddleware(
  middleware: ReturnType<typeof createCsrfProtectionMiddleware>,
  options: IMockRequestOptions,
): { nextCalled: boolean; statusCode: number | null; body: unknown } {
  let nextCalled = false;
  let statusCode: number | null = null;
  let body: unknown = null;

  const req = {
    method: options.method ?? 'POST',
    path: options.path ?? '/api/projects',
    headers: options.headers ?? {},
    cookies: options.cookies ?? {},
  } as unknown as Request;

  const res = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      body = payload;
      return this;
    },
  } as unknown as Response;

  const next: NextFunction = () => {
    nextCalled = true;
  };

  middleware(req, res, next);
  return { nextCalled, statusCode, body };
}

describe('createCsrfProtectionMiddleware', () => {
  const prodMiddleware = createCsrfProtectionMiddleware(
    'https://app.1.2.3.4.sslip.io',
    'https://app.1.2.3.4.sslip.io/api',
  );
  const devMiddleware = createCsrfProtectionMiddleware(
    'http://localhost:3000',
    'http://localhost:4000/api',
  );

  it('пропускает безопасные методы и исключённые эндпоинты (webhook, dev-upload)', () => {
    expect(
      runMiddleware(prodMiddleware, {
        method: 'GET',
        cookies: { access_token: 'tok' },
        headers: { origin: 'https://evil.example' },
      }).nextCalled,
    ).toBe(true);

    expect(
      runMiddleware(prodMiddleware, {
        method: 'POST',
        path: '/api/telegram/webhook',
        cookies: { access_token: 'tok' },
        headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
      }).nextCalled,
    ).toBe(true);

    expect(
      runMiddleware(prodMiddleware, {
        method: 'PUT',
        path: '/api/storage/dev-upload/session-1',
        cookies: { access_token: 'tok' },
        headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
      }).nextCalled,
    ).toBe(true);
  });

  it('отклоняет чужой Origin на cookie-запросах и на /api/auth/login, /api/auth/register', () => {
    const resCookie = runMiddleware(prodMiddleware, {
      method: 'POST',
      path: '/api/projects',
      cookies: { access_token: 'tok' },
      headers: { origin: 'https://evil.1.2.3.4.sslip.io' },
    });
    expect(resCookie.nextCalled).toBe(false);
    expect(resCookie.statusCode).toBe(403);
    expect(resCookie.body).toEqual({
      statusCode: 403,
      code: 'CSRF_ORIGIN_MISMATCH',
      message: 'Недопустимый источник запроса',
    });

    const resLogin = runMiddleware(prodMiddleware, {
      method: 'POST',
      path: '/api/auth/login',
      headers: { origin: 'https://evil.example' },
    });
    expect(resLogin.nextCalled).toBe(false);
    expect(resLogin.statusCode).toBe(403);

    const resRegister = runMiddleware(prodMiddleware, {
      method: 'POST',
      path: '/api/auth/register',
      headers: { origin: 'https://evil.example' },
    });
    expect(resRegister.nextCalled).toBe(false);
    expect(resRegister.statusCode).toBe(403);

    const resLoginCaseAndSlash = runMiddleware(prodMiddleware, {
      method: 'POST',
      path: '/api/auth/LOGIN/',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    expect(resLoginCaseAndSlash.nextCalled).toBe(false);
    expect(resLoginCaseAndSlash.statusCode).toBe(403);
  });

  it('блокирует sibling-subdomain same-site CSRF в same-origin окружении и cross-site везде', () => {
    const siblingSubdomain = runMiddleware(prodMiddleware, {
      method: 'POST',
      path: '/api/projects',
      cookies: { access_token: 'tok' },
      headers: { 'sec-fetch-site': 'same-site' },
    });
    expect(siblingSubdomain.nextCalled).toBe(false);
    expect(siblingSubdomain.statusCode).toBe(403);

    const crossSite = runMiddleware(devMiddleware, {
      method: 'DELETE',
      path: '/api/projects/1',
      cookies: { refresh_token: 'tok' },
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    expect(crossSite.nextCalled).toBe(false);
    expect(crossSite.statusCode).toBe(403);
  });

  it('пропускает same-origin, none, supertest без заголовков и split-origin dev с совпадающим Origin', () => {
    expect(
      runMiddleware(prodMiddleware, {
        method: 'PATCH',
        path: '/api/tasks/1',
        cookies: { access_token: 'tok' },
        headers: {
          origin: 'https://APP.1.2.3.4.sslip.io/',
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
        },
      }).nextCalled,
    ).toBe(true);

    expect(
      runMiddleware(prodMiddleware, {
        method: 'POST',
        path: '/api/auth/login',
        headers: { 'content-type': 'application/json' },
      }).nextCalled,
    ).toBe(true);

    expect(
      runMiddleware(devMiddleware, {
        method: 'POST',
        path: '/api/auth/login',
        headers: {
          origin: 'http://localhost:3000',
          'sec-fetch-site': 'same-site',
          'content-type': 'application/json',
        },
      }).nextCalled,
    ).toBe(true);
  });

  it('отклоняет form-encoded и text/plain Content-Type, но разрешает multipart и octet-stream', () => {
    expect(
      runMiddleware(prodMiddleware, {
        method: 'POST',
        path: '/api/projects',
        cookies: { access_token: 'tok' },
        headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
      }).statusCode,
    ).toBe(403);

    expect(
      runMiddleware(prodMiddleware, {
        method: 'POST',
        path: '/api/projects',
        cookies: { access_token: 'tok' },
        headers: { 'content-type': 'text/plain' },
      }).statusCode,
    ).toBe(403);

    expect(
      runMiddleware(prodMiddleware, {
        method: 'POST',
        path: '/api/attachments',
        cookies: { access_token: 'tok' },
        headers: { 'content-type': 'multipart/form-data; boundary=---123' },
      }).nextCalled,
    ).toBe(true);

    expect(
      runMiddleware(prodMiddleware, {
        method: 'PUT',
        path: '/api/uploads/1',
        cookies: { access_token: 'tok' },
        headers: { 'content-type': 'application/octet-stream' },
      }).nextCalled,
    ).toBe(true);
  });
});
