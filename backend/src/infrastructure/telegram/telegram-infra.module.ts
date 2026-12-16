import { Global, Inject, Module, OnModuleDestroy } from '@nestjs/common';

import { APP_CONFIG, AppConfig } from '@/config/app.config';
import { ConfigModule } from '@/config/config.module';

import { HttpTelegramClient } from './http-telegram.client';
import { NoopTelegramClient } from './noop-telegram.client';
import { ITelegramClient, TELEGRAM_CLIENT } from './telegram-client.interface';

/**
 * Глобальный инфраструктурный модуль адаптера Telegram Bot API.
 *
 * Выбирает `HttpTelegramClient` при наличии `config.telegram` либо `NoopTelegramClient`
 * для офлайн-режима разработки/тестов и гарантирует вызов `dispose()` при остановке
 * приложения (принцип IV).
 */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: TELEGRAM_CLIENT,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): ITelegramClient =>
        config.telegram ? new HttpTelegramClient(config.telegram) : new NoopTelegramClient(),
    },
  ],
  exports: [TELEGRAM_CLIENT],
})
export class TelegramInfraModule implements OnModuleDestroy {
  constructor(
    @Inject(TELEGRAM_CLIENT)
    private readonly client: ITelegramClient,
  ) {}

  /** Детерминированно освобождает внутренние ресурсы клиента Telegram при остановке модуля. */
  public onModuleDestroy(): void {
    this.client.dispose();
  }
}
