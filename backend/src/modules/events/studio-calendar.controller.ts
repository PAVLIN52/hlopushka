import { Controller, Get, Param, Query } from '@nestjs/common';

import { ProjectAction, StudioCalendarDto } from '@hlopushka/shared';

import { ErrorCodes } from '@/core/exceptions';

import { CurrentStudioMembership, StudioAccess } from '@/common/decorators/studio-access.decorator';
import { StudioMembership } from '@/common/guards/studio-access.interface';
import { UuidPipe } from '@/common/pipes/uuid.pipe';

import { StudioCalendarQueryDto } from './dto/events-query.dto';
import { EventsService } from './events.service';

const STUDIO_ID = new UuidPipe('Студия не найдена', ErrorCodes.STUDIO_NOT_FOUND);

/** HTTP-эндпоинт сводного календаря студии (доступные проекты, смены и дедлайны задач). */
@Controller('studios/:studioId/calendar')
export class StudioCalendarController {
  constructor(private readonly events: EventsService) {}

  @Get()
  @StudioAccess(ProjectAction.VIEW)
  public async getStudioCalendar(
    @Param('studioId', STUDIO_ID) studioId: string,
    @CurrentStudioMembership() membership: StudioMembership,
    @Query() query: StudioCalendarQueryDto,
  ): Promise<StudioCalendarDto> {
    return this.events.getStudioCalendar(studioId, membership.userId, membership.role, query);
  }
}
