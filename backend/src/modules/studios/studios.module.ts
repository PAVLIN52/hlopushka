import { Module } from '@nestjs/common';

import { STUDIO_ACCESS_RESOLVER } from '@/common/guards/studio-access.interface';

import { UsersModule } from '@/modules/users/users.module';

import { StudiosController } from './studios.controller';
import { StudiosRepository } from './studios.repository';
import { StudiosService } from './studios.service';

/**
 * Студии и их сотрудники. Экспортирует `StudiosService` и `STUDIO_ACCESS_RESOLVER`, чтобы
 * `@StudioAccess` и проверка роли в студии работали в модуле проектов.
 */
@Module({
  imports: [UsersModule],
  controllers: [StudiosController],
  providers: [StudiosRepository, StudiosService, { provide: STUDIO_ACCESS_RESOLVER, useExisting: StudiosService }],
  exports: [StudiosService, STUDIO_ACCESS_RESOLVER],
})
export class StudiosModule {}
