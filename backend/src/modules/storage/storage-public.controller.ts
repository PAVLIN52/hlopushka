import { Controller, Get, Inject, Param, Query, Res } from '@nestjs/common';
import { Response } from 'express';

import { AppLogger } from '@/core/patterns/singleton';

import { AuthenticatedUser, CurrentUser } from '@/common/decorators/current-user.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { APP_CONFIG, AppConfig } from '@/config/app.config';

import { StorageService } from './storage.service';

const LOG_CONTEXT = 'StoragePublicController';
const DEFAULT_MIME_TYPE = 'application/octet-stream';
const DEFAULT_FILENAME = 'file';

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
 * Публичный callback Google OAuth2 и защищённая JWT выдача локальных dev-файлов.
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
}
