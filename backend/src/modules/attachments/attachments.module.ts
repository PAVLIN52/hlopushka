import { Module } from '@nestjs/common';
import { MulterModule, MulterModuleOptions } from '@nestjs/platform-express';

import { APP_CONFIG, AppConfig } from '@/config/app.config';

import { ProjectsModule } from '@/modules/projects/projects.module';
import { StorageModule } from '@/modules/storage/storage.module';

import { AttachmentsController } from './attachments.controller';
import { AttachmentsRepository } from './attachments.repository';
import { AttachmentsService } from './attachments.service';

const MAX_MULTIPART_FILES = 1;
const MAX_MULTIPART_FIELDS = 10;
const MAX_MULTIPART_FIELD_SIZE_BYTES = 1024;
const MAX_MULTIPART_PARTS = 11;

type HardenedMulterLimits = NonNullable<MulterModuleOptions['limits']> & {
  fieldArrayIndexLimit?: number;
  fieldNestingDepth?: number;
};

/** Модуль вложений проекта: загрузка файлов в облако студии, внешние ссылки, список и удаление. */
@Module({
  imports: [
    ProjectsModule,
    StorageModule,
    MulterModule.registerAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): MulterModuleOptions => {
        const limits: HardenedMulterLimits = {
          fileSize: config.storageMaxUploadBytes,
          files: MAX_MULTIPART_FILES,
          fields: MAX_MULTIPART_FIELDS,
          fieldSize: MAX_MULTIPART_FIELD_SIZE_BYTES,
          parts: MAX_MULTIPART_PARTS,
          fieldArrayIndexLimit: 0,
          fieldNestingDepth: 0,
        };
        return { limits };
      },
    }),
  ],
  controllers: [AttachmentsController],
  providers: [AttachmentsRepository, AttachmentsService],
  exports: [AttachmentsService, AttachmentsRepository],
})
export class AttachmentsModule {}
