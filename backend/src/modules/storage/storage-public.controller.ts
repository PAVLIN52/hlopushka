import type { Readable } from 'node:stream';

import { Controller, Get, Inject, Param, Put, Query, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';

import { ErrorCodes, NotFoundException } from '@/core/exceptions';
import { AppLogger } from '@/core/patterns/singleton';

import { AuthenticatedUser, CurrentUser } from '@/common/decorators/current-user.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { APP_CONFIG, AppConfig } from '@/config/app.config';

import {
  GOOGLE_OAUTH_NONCE_COOKIE,
  GOOGLE_OAUTH_NONCE_COOKIE_PATH,
  StorageService,
} from './storage.service';

const LOG_CONTEXT = 'StoragePublicController';
const DEFAULT_MIME_TYPE = 'application/octet-stream';
const DEFAULT_FILENAME = 'file';
const SAFE_SESSION_ID_PATTERN = /^[0-9a-f-]{8,64}$/i;
const MAX_OAUTH_ERROR_LOG_LENGTH = 64;
const SANDBOX_CSP = "default-src 'none'; sandbox";

/** Строгий белый список MIME-типов, безопасных для inline-выдачи с `nosniff` и `sandbox` CSP. */
const SAFE_INLINE_MIME_TYPES = new Set<string>([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'application/pdf',
  'text/plain',
]);

function normalizeBaseMimeType(mimeType: string): string {
  const withoutParams = mimeType.split(';', 1)[0] ?? '';
  return withoutParams.replace(/[\r\n\0]+/g, '').trim().toLowerCase();
}

function buildContentDisposition(fileName: string, mode: 'inline' | 'attachment'): string {
  const cleaned = fileName.replace(/[\r\n\0]+/g, '').trim() || DEFAULT_FILENAME;
  const asciiFallback =
    cleaned
      .replace(/[^\x20-\x7E]/g, '_')
      .replace(/["\\;]/g, '_')
      .trim() || DEFAULT_FILENAME;
  const encoded = encodeURIComponent(cleaned);
  return `${mode}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function resolveDownloadHeaders(
  mimeType: string,
  fileName: string,
): { contentType: string; contentDisposition: string } {
  const baseMime = normalizeBaseMimeType(mimeType);
  if (SAFE_INLINE_MIME_TYPES.has(baseMime)) {
    return {
      contentType: baseMime === 'text/plain' ? 'text/plain; charset=utf-8' : baseMime,
      contentDisposition: buildContentDisposition(fileName, 'inline'),
    };
  }

  return {
    contentType: DEFAULT_MIME_TYPE,
    contentDisposition: buildContentDisposition(fileName, 'attachment'),
  };
}

function sanitizeLogFragment(raw: string, maxLength = MAX_OAUTH_ERROR_LOG_LENGTH): string {
  let cleaned = '';
  for (let i = 0; i < raw.length && cleaned.length < maxLength; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      continue;
    }
    cleaned += raw[i];
  }
  return cleaned.trim();
}

/**
 * Публичный callback Google OAuth2, приём чанков локальной resumable-загрузки
 * и защищённая JWT выдача локальных dev-файлов.
 */
@Controller('storage')
export class StoragePublicController {
  private readonly logger = AppLogger.getInstance();

  constructor(
    private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 20 } })
  @Get('google/callback')
  public async handleGoogleCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') oauthError: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const errorRedirectUrl = `${this.config.frontendOrigin.replace(/\/+$/, '')}/projects?google=error`;
    const cookies = req.cookies as Record<string, string | undefined> | undefined;
    const nonceFromCookie = cookies?.[GOOGLE_OAUTH_NONCE_COOKIE];

    res.clearCookie(GOOGLE_OAUTH_NONCE_COOKIE, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.isProduction,
      path: GOOGLE_OAUTH_NONCE_COOKIE_PATH,
    });

    if (oauthError || !code || !state) {
      const safeError = oauthError ? sanitizeLogFragment(oauthError) : '';
      this.logger.warn(
        oauthError
          ? `Google OAuth2 callback вернул ошибку: ${safeError || 'unknown'}`
          : 'Google OAuth2 callback без обязательных параметров code/state',
        LOG_CONTEXT,
      );
      res.redirect(errorRedirectUrl);
      return;
    }

    try {
      const redirectUrl = await this.storage.handleGoogleCallback(code, state, nonceFromCookie);
      res.redirect(redirectUrl);
    } catch (error: unknown) {
      const message = error instanceof Error ? sanitizeLogFragment(error.message, 200) : 'Неизвестная ошибка';
      this.logger.warn(`Ошибка обработки Google OAuth2 callback: ${message}`, LOG_CONTEXT);
      res.redirect(errorRedirectUrl);
    }
  }

  @Get('dev-files/:fileId')
  public async getDevFile(
    @Param('fileId') fileId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.storage.readDevFileStreamForUser(fileId, user.id);
    const { contentType, contentDisposition } = resolveDownloadHeaders(
      file.mimeType,
      file.fileName,
    );

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', contentDisposition);
    res.setHeader('Content-Security-Policy', SANDBOX_CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    if (Number.isFinite(file.sizeBytes) && file.sizeBytes >= 0) {
      res.setHeader('Content-Length', String(file.sizeBytes));
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        resolve();
      };

      const cleanupStream = (): void => {
        if (!file.stream.destroyed) {
          file.stream.destroy();
        }
      };

      file.stream.on('error', (error: Error) => {
        this.logger.warn(
          `Ошибка потоковой отдачи dev-файла ${sanitizeLogFragment(fileId, 64)}: ${sanitizeLogFragment(error.message, 200)}`,
          LOG_CONTEXT,
        );
        if (!res.headersSent) {
          res.status(500).end();
        } else if (!res.writableEnded) {
          res.destroy();
        }
        finish();
      });

      res.on('error', () => {
        cleanupStream();
        finish();
      });

      res.on('close', () => {
        cleanupStream();
        finish();
      });

      res.on('finish', finish);

      file.stream.pipe(res);
    });
  }

  /**
   * Принимает чанки прямой resumable-загрузки (`PUT`) для `LocalDevStorageProvider`,
   * эмулируя протокол Google Drive Resumable Upload (`308` с заголовком `Range` или `200`).
   */
  @Public()
  @Throttle({
    default: { ttl: 60_000, limit: () => (process.env.NODE_ENV === 'test' ? 500 : 120) },
  })
  @Put('dev-upload/:sessionId')
  public async putDevUploadChunk(
    @Param('sessionId') sessionId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    if (!SAFE_SESSION_ID_PATTERN.test(sessionId)) {
      throw new NotFoundException(
        'Сессия загрузки не найдена',
        sessionId,
        ErrorCodes.UPLOAD_SESSION_NOT_FOUND,
      );
    }

    const rawContentRange = req.headers['content-range'];
    const contentRange =
      typeof rawContentRange === 'string'
        ? rawContentRange
        : Array.isArray(rawContentRange)
          ? rawContentRange[0]
          : undefined;

    const body: unknown = req.body;
    let source: Readable | Buffer;
    if (Buffer.isBuffer(body)) {
      source = body;
    } else if (req.readableEnded && typeof body === 'string') {
      source = Buffer.from(body, 'utf8');
    } else if (req.readableEnded && body !== null && typeof body === 'object') {
      source = Buffer.from(JSON.stringify(body), 'utf8');
    } else {
      source = req;
    }

    const result = await this.storage.writeDevUploadChunk(sessionId, source, contentRange);

    if (!result.completed) {
      res.setHeader('Range', `bytes=0-${Math.max(0, result.receivedBytes - 1)}`);
      res.setHeader('Access-Control-Expose-Headers', 'Range');
      res.status(308).end();
      return;
    }

    res.status(200).json({
      id: result.providerFileId,
      size: result.receivedBytes,
    });
  }
}
