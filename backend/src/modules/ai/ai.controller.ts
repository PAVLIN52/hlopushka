import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Put } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import { ProjectAction, StudioAiStatusDto } from '@hlopushka/shared';

import { ErrorCodes } from '@/core/exceptions';

import { AuthenticatedUser, CurrentUser } from '@/common/decorators/current-user.decorator';
import { StudioAccess } from '@/common/decorators/studio-access.decorator';
import { UuidPipe } from '@/common/pipes/uuid.pipe';

import { AiService } from './ai.service';
import { UpsertStudioAiKeyRequestDto } from './dto/upsert-studio-ai-key.dto';

const STUDIO_ID_PIPE = new UuidPipe('Студия не найдена', ErrorCodes.STUDIO_NOT_FOUND);

/** HTTP-эндпоинты управления собственным Gemini API-ключом студии (BYOK). */
@Controller('studios/:studioId/ai')
export class AiController {
  constructor(private readonly ai: AiService) {}

  @Get()
  @StudioAccess(ProjectAction.VIEW)
  public async getStatus(
    @Param('studioId', STUDIO_ID_PIPE) studioId: string,
  ): Promise<StudioAiStatusDto> {
    return this.ai.getStatus(studioId);
  }

  @Put()
  @StudioAccess(ProjectAction.MANAGE)
  @Throttle({
    default: { ttl: 60_000, limit: () => (process.env.NODE_ENV === 'test' ? 100 : 10) },
  })
  public async saveStudioKey(
    @Param('studioId', STUDIO_ID_PIPE) studioId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpsertStudioAiKeyRequestDto,
  ): Promise<StudioAiStatusDto> {
    return this.ai.saveStudioKey(studioId, user.id, dto);
  }

  @Delete()
  @StudioAccess(ProjectAction.MANAGE)
  @HttpCode(HttpStatus.NO_CONTENT)
  public async removeStudioKey(
    @Param('studioId', STUDIO_ID_PIPE) studioId: string,
  ): Promise<void> {
    await this.ai.removeStudioKey(studioId);
  }
}
