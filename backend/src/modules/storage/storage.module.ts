import { Module } from '@nestjs/common';

import { StudiosModule } from '@/modules/studios/studios.module';

import { StoragePublicController } from './storage-public.controller';
import { StorageController } from './storage.controller';
import { StorageRepository } from './storage.repository';
import { StorageService } from './storage.service';

/**
 * Модуль облачного хранилища студий (Google Диск OAuth2 и локальный dev-провайдер).
 * Экспортирует `StorageService` и `StorageRepository` для модулей вложений и «Пачки».
 */
@Module({
  imports: [StudiosModule],
  controllers: [StorageController, StoragePublicController],
  providers: [StorageRepository, StorageService],
  exports: [StorageService, StorageRepository],
})
export class StorageModule {}
