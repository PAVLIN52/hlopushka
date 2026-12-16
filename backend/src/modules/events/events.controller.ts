import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Response } from 'express';

import { ProjectAction, ProjectEventDto } from '@hlopushka/shared';

import { ErrorCodes } from '@/core/exceptions';

import { AuthenticatedUser, CurrentUser } from '@/common/decorators/current-user.decorator';
import { ProjectAccess } from '@/common/decorators/project-access.decorator';
import { UuidPipe } from '@/common/pipes/uuid.pipe';

import { CreateEventDto } from './dto/create-event.dto';
import { EventsQueryDto } from './dto/events-query.dto';
import { UpdateEventDto } from './dto/update-event.dto';
import { UpdateRsvpDto } from './dto/update-rsvp.dto';
import { EventsService } from './events.service';

const PROJECT_ID = new UuidPipe('Проект не найден', ErrorCodes.PROJECT_NOT_FOUND);
const EVENT_ID = new UuidPipe('Событие не найдено', ErrorCodes.EVENT_NOT_FOUND);

const EVENT_MUTATION_THROTTLE = {
  default: {
    ttl: 60_000,
    limit: process.env.NODE_ENV === 'test' ? 200 : 20,
  },
} as const;

/** HTTP-эндпоинты смен/событий проекта, RSVP-ответов и скачивания `.ics`-приглашений. */
@Controller('projects/:id/events')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Get()
  @ProjectAccess(ProjectAction.VIEW)
  public async list(
    @Param('id', PROJECT_ID) projectId: string,
    @Query() query: EventsQueryDto,
  ): Promise<ProjectEventDto[]> {
    return this.events.listByProject(projectId, query);
  }

  @Post()
  @Throttle(EVENT_MUTATION_THROTTLE)
  @ProjectAccess(ProjectAction.MANAGE)
  @HttpCode(HttpStatus.CREATED)
  public async create(
    @Param('id', PROJECT_ID) projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateEventDto,
  ): Promise<ProjectEventDto> {
    return this.events.create(projectId, user.id, dto);
  }

  @Patch(':eventId')
  @Throttle(EVENT_MUTATION_THROTTLE)
  @ProjectAccess(ProjectAction.MANAGE)
  public async update(
    @Param('id', PROJECT_ID) projectId: string,
    @Param('eventId', EVENT_ID) eventId: string,
    @Body() dto: UpdateEventDto,
  ): Promise<ProjectEventDto> {
    return this.events.update(projectId, eventId, dto);
  }

  @Delete(':eventId')
  @Throttle(EVENT_MUTATION_THROTTLE)
  @ProjectAccess(ProjectAction.MANAGE)
  @HttpCode(HttpStatus.NO_CONTENT)
  public async delete(
    @Param('id', PROJECT_ID) projectId: string,
    @Param('eventId', EVENT_ID) eventId: string,
  ): Promise<void> {
    await this.events.delete(projectId, eventId);
  }

  @Patch(':eventId/rsvp')
  @ProjectAccess(ProjectAction.VIEW)
  public async updateRsvp(
    @Param('id', PROJECT_ID) projectId: string,
    @Param('eventId', EVENT_ID) eventId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateRsvpDto,
  ): Promise<ProjectEventDto> {
    return this.events.updateRsvp(projectId, eventId, user.id, dto.rsvpStatus);
  }

  @Get(':eventId/invite.ics')
  @ProjectAccess(ProjectAction.VIEW)
  @Header('Content-Type', 'text/calendar; charset=utf-8')
  @Header('Cache-Control', 'no-store, private')
  public async downloadInvite(
    @Param('id', PROJECT_ID) projectId: string,
    @Param('eventId', EVENT_ID) eventId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const ics = await this.events.buildEventInviteIcs(projectId, eventId);
    res.setHeader('Content-Disposition', `attachment; filename="event-${eventId}.ics"`);
    return ics;
  }
}
