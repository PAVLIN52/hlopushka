import { Module } from '@nestjs/common';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';

import { CalendarController } from './calendar.controller';
import { CalendarRepository } from './calendar.repository';
import { CalendarService } from './calendar.service';

/**
 * Модуль персональной `webcal://`-подписки и публичного `.ics`-фида пользователя (Issue #51).
 *
 * `ThrottlerGuard` подключается точечно к `GET /calendar/:tokenFile`, без глобального `APP_GUARD`,
 * чтобы не ограничивать остальные эндпоинты и интеграционные тесты.
 */
@Module({
  imports: [
    ThrottlerModule.forRoot([
      {
        name: 'default',
        ttl: 60_000,
        limit: 60,
      },
    ]),
  ],
  controllers: [CalendarController],
  providers: [CalendarRepository, CalendarService, ThrottlerGuard],
  exports: [CalendarService],
})
export class CalendarModule {}
