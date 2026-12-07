import { Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { Response } from 'express';

import { CalendarSubscriptionDto } from '@hlopushka/shared';

import { AuthenticatedUser, CurrentUser } from '@/common/decorators/current-user.decorator';
import { Public } from '@/common/decorators/public.decorator';

import { CalendarService } from './calendar.service';

const ICS_CONTENT_TYPE = 'text/calendar; charset=utf-8';
const ICS_CACHE_CONTROL = 'no-store, private';
const ICS_INLINE_DISPOSITION = 'inline; filename="hlopushka.ics"';
const ICS_ATTACHMENT_DISPOSITION = 'attachment; filename="hlopushka.ics"';

/**
 * HTTP-эндпоинты персональной календарной подписки и публичного `.ics`-фида (US4, FR-204).
 *
 * Статические маршруты `subscription` и `subscription/rotate` объявлены выше `:tokenFile`,
 * чтобы Express/NestJS всегда сопоставлял их раньше динамического параметра.
 */
@Controller('calendar')
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @Get('subscription')
  public async getSubscription(@CurrentUser() user: AuthenticatedUser): Promise<CalendarSubscriptionDto> {
    return this.calendar.getSubscription(user.id);
  }

  @Post('subscription/rotate')
  @HttpCode(HttpStatus.OK)
  public async rotateSubscription(@CurrentUser() user: AuthenticatedUser): Promise<CalendarSubscriptionDto> {
    return this.calendar.rotateSubscription(user.id);
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get(':tokenFile')
  public async getFeed(
    @Param('tokenFile') tokenFile: string,
    @Query('download') download: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const ics = await this.calendar.buildUserFeedIcs(tokenFile);
    res.setHeader('Content-Type', ICS_CONTENT_TYPE);
    res.setHeader('Cache-Control', ICS_CACHE_CONTROL);
    res.setHeader(
      'Content-Disposition',
      download === '1' ? ICS_ATTACHMENT_DISPOSITION : ICS_INLINE_DISPOSITION,
    );
    return ics;
  }
}
