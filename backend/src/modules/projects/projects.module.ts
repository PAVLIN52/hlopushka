import { Module } from '@nestjs/common';

import { PROJECT_ACCESS_RESOLVER } from '@/common/guards/project-access.interface';

import { StudiosModule } from '@/modules/studios/studios.module';

import { ProjectsController, StudioProjectsController } from './projects.controller';
import { ProjectsRepository } from './projects.repository';
import { ProjectsService } from './projects.service';

/**
 * Проекты студий и их участники. Экспортирует `PROJECT_ACCESS_RESOLVER`, чтобы `@ProjectAccess`
 * работал и в модулях доски и задач.
 */
@Module({
  imports: [StudiosModule],
  controllers: [StudioProjectsController, ProjectsController],
  providers: [
    ProjectsRepository,
    ProjectsService,
    { provide: PROJECT_ACCESS_RESOLVER, useExisting: ProjectsService },
  ],
  exports: [ProjectsService, PROJECT_ACCESS_RESOLVER],
})
export class ProjectsModule {}
