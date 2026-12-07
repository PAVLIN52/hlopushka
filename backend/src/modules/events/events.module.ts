import { Module } from '@nestjs/common';

import { MailModule } from '@/infrastructure/mail';

import { ProjectsModule } from '@/modules/projects/projects.module';
import { StudiosModule } from '@/modules/studios/studios.module';

import { EventsController } from './events.controller';
import { EventsRepository } from './events.repository';
import { EventsService } from './events.service';
import { StudioCalendarController } from './studio-calendar.controller';

/** Модуль смен/событий проекта, RSVP-ответов и сводного календаря студии. */
@Module({
  imports: [ProjectsModule, StudiosModule, MailModule],
  controllers: [EventsController, StudioCalendarController],
  providers: [EventsRepository, EventsService],
  exports: [EventsService, EventsRepository],
})
export class EventsModule {}
