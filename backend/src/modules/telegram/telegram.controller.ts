import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';

import {
  ProjectAction,
  StudioTelegramStatusDto,
  TelegramLinkCodeDto,
  TelegramUserStatusDto,
} from '@hlopushka/shared';

import { ErrorCodes } from '@/core/exceptions';

import { AuthenticatedUser, CurrentUser } from '@/common/decorators/current-user.decorator';
import { StudioAccess } from '@/common/decorators/studio-access.decorator';
import { UuidPipe } from '@/common/pipes/uuid.pipe';

import { UpdateTelegramNotificationsDto } from './dto/update-telegram-notifications.dto';
import { TelegramService } from './telegram.service';

const CHAT_LINK_ID = new UuidPipe(
  'Привязанный чат Telegram не найден',
  ErrorCodes.TELEGRAM_CHAT_NOT_FOUND,
);
const LINK_CODE_THROTTLE_LIMIT = process.env.NODE_ENV === 'test' ? 100 : 10;

/**
 * Защищённые JWT HTTP-эндпоинты управления личной привязкой Telegram
 * и групповыми чатами студии.
 */
@Controller()
export class TelegramController {
  constructor(private readonly telegram: TelegramService) {}

  @Get('telegram/me')
  public async getMyStatus(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<TelegramUserStatusDto> {
    return this.telegram.getMyStatus(user.id);
  }

  @Post('telegram/me/link-code')
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { ttl: 60_000, limit: LINK_CODE_THROTTLE_LIMIT } })
  public async createUserLinkCode(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<TelegramLinkCodeDto> {
    return this.telegram.createUserLinkCode(user.id);
  }

  @Patch('telegram/me/notifications')
  public async updateMyNotifications(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateTelegramNotificationsDto,
  ): Promise<TelegramUserStatusDto> {
    return this.telegram.updateMyNotifications(user.id, dto.enabled);
  }

  @Delete('telegram/me')
  @HttpCode(HttpStatus.NO_CONTENT)
  public async unlinkMyAccount(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    await this.telegram.unlinkMyAccount(user.id);
  }

  @Get('studios/:studioId/telegram')
  @StudioAccess(ProjectAction.VIEW)
  public async getStudioStatus(
    @Param('studioId') studioId: string,
  ): Promise<StudioTelegramStatusDto> {
    return this.telegram.getStudioStatus(studioId);
  }

  @Post('studios/:studioId/telegram/link-code')
  @StudioAccess(ProjectAction.MANAGE)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { ttl: 60_000, limit: LINK_CODE_THROTTLE_LIMIT } })
  public async createStudioChatLinkCode(
    @Param('studioId') studioId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<TelegramLinkCodeDto> {
    return this.telegram.createStudioChatLinkCode(studioId, user.id);
  }

  @Delete('studios/:studioId/telegram/chats/:chatLinkId')
  @StudioAccess(ProjectAction.MANAGE)
  @HttpCode(HttpStatus.NO_CONTENT)
  public async unlinkStudioChat(
    @Param('studioId') studioId: string,
    @Param('chatLinkId', CHAT_LINK_ID) chatLinkId: string,
  ): Promise<void> {
    await this.telegram.unlinkStudioChat(studioId, chatLinkId);
  }
}
