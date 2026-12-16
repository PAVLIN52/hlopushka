import { Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Res } from '@nestjs/common';
import { Response } from 'express';

import { GoogleAuthUrlDto, ProjectAction, StudioStorageStatusDto } from '@hlopushka/shared';

import { AuthenticatedUser, CurrentUser } from '@/common/decorators/current-user.decorator';
import { StudioAccess } from '@/common/decorators/studio-access.decorator';
import { APP_CONFIG, AppConfig } from '@/config/app.config';

import {
  GOOGLE_OAUTH_NONCE_COOKIE,
  GOOGLE_OAUTH_NONCE_COOKIE_PATH,
  GOOGLE_OAUTH_NONCE_TTL_MS,
  StorageService,
} from './storage.service';

/** HTTP-эндпоинты управления подключением облачного хранилища студии. */
@Controller('studios/:studioId/storage')
export class StorageController {
  constructor(
    private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get()
  @StudioAccess(ProjectAction.VIEW)
  public async getStatus(@Param('studioId') studioId: string): Promise<StudioStorageStatusDto> {
    return this.storage.getStatus(studioId);
  }

  @Get('google/auth-url')
  @StudioAccess(ProjectAction.MANAGE)
  public getGoogleAuthUrl(
    @Param('studioId') studioId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ): GoogleAuthUrlDto {
    const { authUrl, nonce } = this.storage.createGoogleAuthFlow(studioId, user.id);
    res.cookie(GOOGLE_OAUTH_NONCE_COOKIE, nonce, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.isProduction,
      path: GOOGLE_OAUTH_NONCE_COOKIE_PATH,
      maxAge: GOOGLE_OAUTH_NONCE_TTL_MS,
    });
    return { authUrl };
  }

  @Delete()
  @StudioAccess(ProjectAction.MANAGE)
  @HttpCode(HttpStatus.NO_CONTENT)
  public async disconnect(@Param('studioId') studioId: string): Promise<void> {
    await this.storage.disconnect(studioId);
  }
}
