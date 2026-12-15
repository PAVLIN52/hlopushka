import { Module } from '@nestjs/common';

import { ProjectsModule } from '@/modules/projects/projects.module';
import { StorageModule } from '@/modules/storage/storage.module';

import { AttachmentsController } from './attachments.controller';
import { AttachmentsRepository } from './attachments.repository';
import { AttachmentsService } from './attachments.service';

/** Модуль вложений проекта: загрузка файлов в облако студии, внешние ссылки, список и удаление. */
@Module({
  imports: [ProjectsModule, StorageModule],
  controllers: [AttachmentsController],
  providers: [AttachmentsRepository, AttachmentsService],
  exports: [AttachmentsService, AttachmentsRepository],
})
export class AttachmentsModule {}
