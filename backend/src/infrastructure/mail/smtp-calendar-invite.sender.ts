import { OnModuleDestroy } from '@nestjs/common';
import nodemailer from 'nodemailer';

import { AppLogger } from '@/core/patterns/singleton';

import { ISmtpConfig } from '@/config/app.config';

import { ICalendarInviteEmail, ICalendarInviteSender } from './calendar-invite-sender.interface';

const LOG_CONTEXT = 'Mail';

/** Таймаут установки TCP-соединения с SMTP-сервером (10 секунд). */
export const SMTP_CONNECTION_TIMEOUT_MS = 10_000;

/** Таймаут ожидания приветствия SMTP-сервера (10 секунд). */
export const SMTP_GREETING_TIMEOUT_MS = 10_000;

/** Таймаут простоя SMTP-сокета (15 секунд). */
export const SMTP_SOCKET_TIMEOUT_MS = 15_000;

/** Максимальное число получателей в одном вызове отправки приглашения. */
export const MAX_RECIPIENTS = 50;

/** Длительность скользящего окна ограничения отправки писем (1 минута). */
export const MAIL_RATE_WINDOW_MS = 60_000;

/** Глобальный лимит отправки писем в минуту (в тестах ослабляется). */
export const MAIL_GLOBAL_LIMIT_PER_MINUTE = 50;

/** Лимит отправки писем одному получателю в минуту (в тестах ослабляется). */
export const MAIL_PER_RECIPIENT_LIMIT_PER_MINUTE = 10;

const MAX_TRACKED_RECIPIENTS = 10_000;

/** Настройки скользящего окна ограничения скорости отправки SMTP. */
export interface ISmtpRateLimitOptions {
  readonly windowMs?: number;
  readonly globalLimit?: number;
  readonly perRecipientLimit?: number;
}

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
  private readonly rateWindowMs: number;
  private readonly globalLimit: number;
  private readonly perRecipientLimit: number;
  private globalSendTimestamps: number[] = [];
  private readonly recipientSendTimestamps = new Map<string, number[]>();
  private disposed = false;

  /** Инициализирует SMTP-транспорт по параметрам конфигурации. */
  constructor(config: ISmtpConfig, rateLimit?: ISmtpRateLimitOptions) {
    this.from = config.from;
    const isTest = process.env.NODE_ENV === 'test';
    this.rateWindowMs = rateLimit?.windowMs ?? MAIL_RATE_WINDOW_MS;
    this.globalLimit =
      rateLimit?.globalLimit ??
      (isTest ? MAIL_GLOBAL_LIMIT_PER_MINUTE * 10 : MAIL_GLOBAL_LIMIT_PER_MINUTE);
    this.perRecipientLimit =
      rateLimit?.perRecipientLimit ??
      (isTest ? MAIL_PER_RECIPIENT_LIMIT_PER_MINUTE * 10 : MAIL_PER_RECIPIENT_LIMIT_PER_MINUTE);

    this.transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      requireTLS: !config.secure,
      connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
      greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
      socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
      ...(config.user ? { auth: { user: config.user, pass: config.pass ?? '' } } : {}),
    });
  }

  /**
   * Отправляет письмо с календарным вложением `invite.ics` каждому получателю.
   * Ошибка доставки одному адресату логируется и не прерывает отправку остальным.
   */
  public async sendInvite(payload: ICalendarInviteEmail): Promise<void> {
    if (payload.to.length === 0) return;

    let recipients = payload.to;
    if (recipients.length > MAX_RECIPIENTS) {
      this.logger.warn(
        `Превышен лимит получателей приглашения (${recipients.length} > ${MAX_RECIPIENTS}); отправка ограничена первыми ${MAX_RECIPIENTS}`,
        LOG_CONTEXT,
      );
      recipients = recipients.slice(0, MAX_RECIPIENTS);
    }

    for (const recipient of recipients) {
      const now = Date.now();
      const limitResult = this.consumeRateLimitSlot(recipient.email, now);
      if (limitResult === 'global') {
        this.logger.warn(
          `Достигнут глобальный лимит отправки писем (${this.globalLimit}/мин); оставшиеся получатели пропущены`,
          LOG_CONTEXT,
        );
        break;
      }
      if (limitResult === 'recipient') {
        this.logger.warn(
          `Достигнут лимит отправки писем для ${recipient.email} (${this.perRecipientLimit}/мин); отправка пропущена`,
          LOG_CONTEXT,
        );
        continue;
      }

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
    this.globalSendTimestamps = [];
    this.recipientSendTimestamps.clear();
    this.transporter.close();
  }

  private consumeRateLimitSlot(email: string, now: number): 'ok' | 'global' | 'recipient' {
    const cutoff = now - this.rateWindowMs;
    this.globalSendTimestamps = this.globalSendTimestamps.filter((ts) => ts > cutoff);
    if (this.globalSendTimestamps.length >= this.globalLimit) {
      return 'global';
    }

    const key = email.trim().toLowerCase();
    const existing = this.recipientSendTimestamps.get(key);
    const activeRecipientTimestamps = existing ? existing.filter((ts) => ts > cutoff) : [];
    if (activeRecipientTimestamps.length >= this.perRecipientLimit) {
      this.recipientSendTimestamps.set(key, activeRecipientTimestamps);
      return 'recipient';
    }

    if (!existing && this.recipientSendTimestamps.size >= MAX_TRACKED_RECIPIENTS) {
      this.pruneTrackedRecipients(cutoff);
    }

    this.globalSendTimestamps.push(now);
    activeRecipientTimestamps.push(now);
    // Обновляем позицию ключа в Map для порядка вытеснения при переполнении.
    this.recipientSendTimestamps.delete(key);
    this.recipientSendTimestamps.set(key, activeRecipientTimestamps);
    return 'ok';
  }

  private pruneTrackedRecipients(cutoff: number): void {
    for (const [key, timestamps] of this.recipientSendTimestamps.entries()) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        this.recipientSendTimestamps.delete(key);
      } else {
        this.recipientSendTimestamps.set(key, fresh);
      }
    }
    while (this.recipientSendTimestamps.size >= MAX_TRACKED_RECIPIENTS) {
      const oldestKey = this.recipientSendTimestamps.keys().next().value;
      if (oldestKey === undefined) break;
      this.recipientSendTimestamps.delete(oldestKey);
    }
  }
}
