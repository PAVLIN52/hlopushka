import { OnModuleDestroy } from '@nestjs/common';
import nodemailer from 'nodemailer';

import { AppLogger } from '@/core/patterns/singleton';

import { ISmtpConfig } from '@/config/app.config';

import { ICalendarInviteEmail, ICalendarInviteSender } from './calendar-invite-sender.interface';

const LOG_CONTEXT = 'Mail';

/**
 * SMTP-отправитель календарных `.ics`-приглашений на базе `nodemailer`.
 *
 * Паттерн «Стратегия» (Strategy, принцип V): реализация `ICalendarInviteSender`
 * для боевой доставки писем с MIME-вложением `text/calendar`.
 * Принцип IV (детерминированное освобождение ресурсов): закрывает транспорт
 * `nodemailer` в `dispose()` и хуке жизненного цикла `onModuleDestroy()`.
 */
export class SmtpCalendarInviteSender implements ICalendarInviteSender, OnModuleDestroy {
  private readonly logger = AppLogger.getInstance();
  private readonly transporter: ReturnType<typeof nodemailer.createTransport>;
  private readonly from: string;
  private disposed = false;

  /** Инициализирует SMTP-транспорт по параметрам конфигурации. */
  constructor(config: ISmtpConfig) {
    this.from = config.from;
    this.transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      ...(config.user ? { auth: { user: config.user, pass: config.pass ?? '' } } : {}),
    });
  }

  /**
   * Отправляет письмо с календарным вложением `invite.ics` каждому получателю.
   * Ошибка доставки одному адресату логируется и не прерывает отправку остальным.
   */
  public async sendInvite(payload: ICalendarInviteEmail): Promise<void> {
    if (payload.to.length === 0) return;

    for (const recipient of payload.to) {
      try {
        await this.transporter.sendMail({
          from: this.from,
          to: { name: recipient.name, address: recipient.email },
          subject: payload.subject,
          text: payload.text,
          icalEvent: {
            filename: 'invite.ics',
            method: payload.method,
            content: payload.icsContent,
          },
        });
      } catch (err: unknown) {
        const reason = err instanceof Error ? err.message : String(err);
        this.logger.error(
          `Не удалось отправить приглашение (${payload.method}) для ${recipient.email}: ${reason}`,
          LOG_CONTEXT,
        );
      }
    }
  }

  /** Освобождает ресурсы при остановке модуля NestJS (принцип IV). */
  public onModuleDestroy(): void {
    this.dispose();
  }

  /** Детерминированно закрывает пул/соединение SMTP-транспорта (идемпотентно). */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.transporter.close();
  }
}
