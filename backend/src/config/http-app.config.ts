import { INestApplication } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import helmet from 'helmet';

import { CustomExceptionFilter } from '@/common/filters/custom-exception.filter';
import { createValidationPipe } from '@/common/pipes/validation.pipe';
import { BoardIoAdapter } from '@/infrastructure/realtime/board-io.adapter';

import { AppConfig } from './app.config';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const TELEGRAM_WEBHOOK_PATH = '/api/telegram/webhook';
const DEV_UPLOAD_PREFIX = '/api/storage/dev-upload/';
const AUTH_ENTRY_PATHS = new Set(['/api/auth/login', '/api/auth/register']);

const CSRF_FORBIDDEN_BODY = {
  statusCode: 403,
  code: 'CSRF_ORIGIN_MISMATCH',
  message: 'Недопустимый источник запроса',
} as const;

/** Нормализует HTTP-источник (`Origin`) в нижний регистр без пути; при ошибке возвращает `null`. */
function normalizeOrigin(rawOrigin: string): string | null {
  try {
    return new URL(rawOrigin.trim()).origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Создаёт Express-middleware защиты от CSRF для изменяющих HTTP-запросов:
 * проверяет `Origin`, `Sec-Fetch-Site` и запрещённые типы контента HTML-форм.
 */
export function createCsrfProtectionMiddleware(
  frontendOrigin: string,
  publicApiUrl?: string,
): RequestHandler {
  const allowedOrigin = normalizeOrigin(frontendOrigin);
  const apiOrigin = publicApiUrl ? normalizeOrigin(publicApiUrl) : null;
  const isSplitOriginSetup = Boolean(allowedOrigin && apiOrigin && allowedOrigin !== apiOrigin);

  return (req: Request, res: Response, next: NextFunction): void => {
    const method = req.method.toUpperCase();
    if (!STATE_CHANGING_METHODS.has(method)) {
      next();
      return;
    }

    const normalizedPath = req.path.toLowerCase().replace(/\/+$/, '');
    if (
      normalizedPath === TELEGRAM_WEBHOOK_PATH ||
      (method === 'PUT' && normalizedPath.startsWith(DEV_UPLOAD_PREFIX))
    ) {
      next();
      return;
    }

    const cookies = req.cookies as Record<string, unknown> | undefined;
    const hasAuthCookie = Boolean(cookies?.access_token || cookies?.refresh_token);
    if (!hasAuthCookie && !AUTH_ENTRY_PATHS.has(normalizedPath)) {
      next();
      return;
    }

    const originHeader = req.headers.origin;
    let normalizedRequestOrigin: string | null = null;
    if (typeof originHeader === 'string') {
      normalizedRequestOrigin = normalizeOrigin(originHeader);
      if (!normalizedRequestOrigin || !allowedOrigin || normalizedRequestOrigin !== allowedOrigin) {
        res.status(403).json(CSRF_FORBIDDEN_BODY);
        return;
      }
    }

    const fetchSiteHeader = req.headers['sec-fetch-site'];
    if (typeof fetchSiteHeader === 'string') {
      const fetchSite = fetchSiteHeader.trim().toLowerCase();
      const allowedSameSiteSplitOrigin =
        fetchSite === 'same-site' &&
        isSplitOriginSetup &&
        normalizedRequestOrigin !== null &&
        normalizedRequestOrigin === allowedOrigin;

      if (fetchSite !== 'same-origin' && fetchSite !== 'none' && !allowedSameSiteSplitOrigin) {
        res.status(403).json(CSRF_FORBIDDEN_BODY);
        return;
      }
    }

    const contentTypeHeader = req.headers['content-type'];
    if (typeof contentTypeHeader === 'string') {
      const contentType = contentTypeHeader.trim().toLowerCase();
      if (
        contentType.startsWith('application/x-www-form-urlencoded') ||
        contentType.startsWith('text/plain')
      ) {
        res.status(403).json(CSRF_FORBIDDEN_BODY);
        return;
      }
    }

    next();
  };
}

/**
 * Общая настройка HTTP-приложения: одинаковая для `main.ts` и e2e-тестов,
 * чтобы тесты проверяли ровно то, что работает в бою.
 */
export function configureHttpApp(app: INestApplication, config: AppConfig): void {
  // Доверяем одному reverse-proxy (Caddy/Nginx) для корректных Secure-кук и IP в rate-limiter.
  const expressApp = app.getHttpAdapter().getInstance() as Express;
  if (typeof expressApp.set === 'function') {
    expressApp.set('trust proxy', 1);
  }

  app.setGlobalPrefix('api');
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app.use(cookieParser());
  app.use(createCsrfProtectionMiddleware(config.frontendOrigin, config.publicApiUrl));
  app.enableCors({ origin: config.frontendOrigin, credentials: true });
  app.useWebSocketAdapter(
    new BoardIoAdapter(app, config.frontendOrigin, config.jwtAccessSecret),
  );
  app.useGlobalPipes(createValidationPipe());
  app.useGlobalFilters(new CustomExceptionFilter());
  // Принцип IV: при SIGTERM/SIGINT вызываются onModuleDestroy/onApplicationShutdown.
  app.enableShutdownHooks();
}
