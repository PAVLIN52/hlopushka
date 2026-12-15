import type { Readable } from 'node:stream';

import { Controller, Get, Inject, Param, Put, Query, Req, Res } from '@nestjs/common';
import { Request, Response } from 'express';

import { ErrorCodes, NotFoundException } from '@/core/exceptions';
import { AppLogger } from '@/core/patterns/singleton';

import { AuthenticatedUser, CurrentUser } from '@/common/decorators/current-user.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { APP_CONFIG, AppConfig } from '@/config/app.config';

import { StorageService } from './storage.service';

const LOG_CONTEXT = 'StoragePublicController';
const DEFAULT_MIME_TYPE = 'application/octet-stream';
const DEFAULT_FILENAME = 'file';
const SAFE_SESSION_ID_PATTERN = /^[0-9a-f-]{8,64}$/i;

function sanitizeMimeType(mimeType: string): string {
  const cleaned = mimeType.replace(/[\r\n]+/g, '').trim();
  return cleaned.length > 0 ? cleaned : DEFAULT_MIME_TYPE;
}

function buildContentDisposition(fileName: string): string {
  const cleaned = fileName.replace(/[\r\n\0]+/g, '').trim() || DEFAULT_FILENAME;
  const asciiFallback =
    cleaned
      .replace(/[^\x20-\x7E]/g, '_')
      .replace(/["\\;]/g, '_')
      .trim() || DEFAULT_FILENAME;
  const encoded = encodeURIComponent(cleaned);
  return `inline; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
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
  @Get('google/callback')
  public async handleGoogleCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') oauthError: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const errorRedirectUrl = `${this.config.frontendOrigin.replace(/\/+$/, '')}/projects?google=error`;

    if (oauthError || !code || !state) {
      this.logger.warn(
        oauthError
          ? `Google OAuth2 callback вернул ошибку: ${oauthError}`
          : 'Google OAuth2 callback без обязательных параметров code/state',
        LOG_CONTEXT,
      );
      res.redirect(errorRedirectUrl);
      return;
    }

    try {
      const redirectUrl = await this.storage.handleGoogleCallback(code, state);
      res.redirect(redirectUrl);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Неизвестная ошибка';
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
    const file = await this.storage.readDevFileForUser(fileId, user.id);

    res.setHeader('Content-Type', sanitizeMimeType(file.mimeType));
    res.setHeader('Content-Disposition', buildContentDisposition(file.fileName));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(file.buffer);
  }

  /**
   * Принимает чанки прямой resumable-загрузки (`PUT`) для `LocalDevStorageProvider`,
   * эмулируя протокол Google Drive Resumable Upload (`308` с заголовком `Range` или `200`).
   */
  @Public()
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
