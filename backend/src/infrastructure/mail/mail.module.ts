import { Global, Inject, Module, OnModuleDestroy } from '@nestjs/common';

import { APP_CONFIG, AppConfig } from '@/config/app.config';
import { ConfigModule } from '@/config/config.module';

import { CALENDAR_INVITE_SENDER, ICalendarInviteSender } from './calendar-invite-sender.interface';
import { NoopCalendarInviteSender } from './noop-calendar-invite.sender';
import { SmtpCalendarInviteSender } from './smtp-calendar-invite.sender';

/**
 * Глобальный инфраструктурный модуль отправки календарных `.ics`-приглашений.
 *
 * Выбирает реализацию `ICalendarInviteSender` по наличию `config.smtp` и гарантирует
 * вызов `dispose()` при завершении работы приложения (принцип IV).
 */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: CALENDAR_INVITE_SENDER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): ICalendarInviteSender =>
        config.smtp ? new SmtpCalendarInviteSender(config.smtp) : new NoopCalendarInviteSender(),
    },
  ],
  exports: [CALENDAR_INVITE_SENDER],
})
export class MailModule implements OnModuleDestroy {
  constructor(
    @Inject(CALENDAR_INVITE_SENDER)
    private readonly sender: ICalendarInviteSender,
  ) {}

  /** Гарантированно освобождает транспорт отправителя при остановке модуля. */
  public onModuleDestroy(): void {
    this.sender.dispose();
  }
}
