/** Токен DI для внедрения отправителя календарных `.ics`-приглашений. */
export const CALENDAR_INVITE_SENDER = Symbol('CALENDAR_INVITE_SENDER');

/** Метод календарного приглашения iCalendar (RFC 5546). */
export type CalendarInviteMethod = 'REQUEST' | 'CANCEL';

/** Получатель календарного приглашения. */
export interface ICalendarInviteRecipient {
  readonly name: string;
  readonly email: string;
}

/** Данные письма с вложенным календарным приглашением `.ics`. */
export interface ICalendarInviteEmail {
  readonly to: readonly ICalendarInviteRecipient[];
  readonly subject: string;
  readonly text: string;
  readonly method: CalendarInviteMethod;
  readonly icsContent: string;
}

/**
 * Контракт отправителя календарных `.ics`-приглашений.
 *
 * Паттерн «Стратегия» (Strategy, принцип V) в инфраструктурном слое:
 * в зависимости от конфигурации используется либо SMTP-отправка, либо Noop-заглушка.
 * Принцип IV: реализации обязаны освобождать внешние ресурсы через `dispose()`.
 */
export interface ICalendarInviteSender {
  /** Отправляет календарное приглашение (`REQUEST` или `CANCEL`) указанным получателям. */
  sendInvite(payload: ICalendarInviteEmail): Promise<void>;

  /** Детерминированно освобождает ресурсы отправителя (соединения SMTP и т.п.). */
  dispose(): void;
}
