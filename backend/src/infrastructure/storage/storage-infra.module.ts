import { Global, Module, OnModuleDestroy } from '@nestjs/common';

import { ConfigModule } from '@/config/config.module';

import { GoogleDriveStorageProvider } from './google-drive.storage-provider';
import { LocalDevStorageProvider } from './local-dev.storage-provider';
import { TokenCipher } from './token-cipher';

/**
 * Глобальный инфраструктурный модуль облачного хранилища вложений.
 *
 * Предоставляет шифрование OAuth-токенов (`TokenCipher`) и оба адаптера
 * хранилища (`GoogleDriveStorageProvider` и `LocalDevStorageProvider`),
 * гарантируя вызов `dispose()` при остановке приложения (принцип IV).
 */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [TokenCipher, GoogleDriveStorageProvider, LocalDevStorageProvider],
  exports: [TokenCipher, GoogleDriveStorageProvider, LocalDevStorageProvider],
})
export class StorageInfraModule implements OnModuleDestroy {
  constructor(
    private readonly googleDriveProvider: GoogleDriveStorageProvider,
    private readonly localDevProvider: LocalDevStorageProvider,
  ) {}

  /** Детерминированно освобождает кэши и ресурсы провайдеров при остановке модуля. */
  public onModuleDestroy(): void {
    this.googleDriveProvider.dispose();
    this.localDevProvider.dispose();
  }
}
