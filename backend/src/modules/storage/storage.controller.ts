import { Controller, Delete, Get, HttpCode, HttpStatus, Param } from '@nestjs/common';

import { GoogleAuthUrlDto, ProjectAction, StudioStorageStatusDto } from '@hlopushka/shared';

import { AuthenticatedUser, CurrentUser } from '@/common/decorators/current-user.decorator';
import { StudioAccess } from '@/common/decorators/studio-access.decorator';

import { StorageService } from './storage.service';

/** HTTP-эндпоинты управления подключением облачного хранилища студии. */
@Controller('studios/:studioId/storage')
export class StorageController {
  constructor(private readonly storage: StorageService) {}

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
  ): GoogleAuthUrlDto {
    return this.storage.getGoogleAuthUrl(studioId, user.id);
  }

  @Delete()
  @StudioAccess(ProjectAction.MANAGE)
  @HttpCode(HttpStatus.NO_CONTENT)
  public async disconnect(@Param('studioId') studioId: string): Promise<void> {
    await this.storage.disconnect(studioId);
  }
}
