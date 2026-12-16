import { INestApplication } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import type { Express } from 'express';
import helmet from 'helmet';

import { CustomExceptionFilter } from '@/common/filters/custom-exception.filter';
import { createValidationPipe } from '@/common/pipes/validation.pipe';
import { BoardIoAdapter } from '@/infrastructure/realtime/board-io.adapter';

import { AppConfig } from './app.config';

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
  app.enableCors({ origin: config.frontendOrigin, credentials: true });
  app.useWebSocketAdapter(new BoardIoAdapter(app, config.frontendOrigin));
  app.useGlobalPipes(createValidationPipe());
  app.useGlobalFilters(new CustomExceptionFilter());
  // Принцип IV: при SIGTERM/SIGINT вызываются onModuleDestroy/onApplicationShutdown.
  app.enableShutdownHooks();
}
