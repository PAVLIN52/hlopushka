import { OnModuleDestroy } from '@nestjs/common';

import { AppLogger } from '@/core/patterns/singleton';

import { ICalendarInviteEmail, ICalendarInviteSender } from './calendar-invite-sender.interface';

const LOG_CONTEXT = 'Mail';

/**
 * Заглушка отправителя календарных приглашений при незаданном `SMTP_HOST`.
 *
 * Паттерн «Стратегия» (Strategy, принцип V): реализация `ICalendarInviteSender`
 * для локальной разработки и тестов без SMTP-сервера — фиксирует факт отправки
 * в журнале `AppLogger` без вывода секретов.
 */
export class NoopCalendarInviteSender implements ICalendarInviteSender, OnModuleDestroy {
  private readonly logger = AppLogger.getInstance();

  /** Логирует метод (`REQUEST`/`CANCEL`), тему письма и число получателей. */
  public async sendInvite(payload: ICalendarInviteEmail): Promise<void> {
    if (payload.to.length === 0) return;

    this.logger.log(
      `SMTP не настроен: пропущена отправка ${payload.method} «${payload.subject}» (получателей: ${payload.to.length})`,
      LOG_CONTEXT,
    );
  }

  /** Хук жизненного цикла NestJS (принцип IV). */
  public onModuleDestroy(): void {
    this.dispose();
  }

  /** Освобождение ресурсов (для заглушки не требуется). */
  public dispose(): void {
    // Внешних соединений нет.
  }
}
