import { ErrorCodes, ValidationException } from '@/core/exceptions';

import {
  buildCalendarLines,
  buildVEventLines,
  ICalendarExportPayload,
  ICalendarExportStrategy,
  ICalendarVEvent,
} from './calendar-export.strategy';

/**
 * Паттерн Strategy. Стратегия генерации одиночного календарного приглашения
 * (`METHOD:REQUEST`) или отмены (`METHOD:CANCEL`) в формате RFC 5545 / RFC 5546.
 */
export class IcsInviteExportStrategy implements ICalendarExportStrategy {
  /**
   * Сериализует одиночное приглашение или отмену события.
   * Требует `method` равный `REQUEST` или `CANCEL` и ровно одно событие в `events`.
   */
  public export(payload: ICalendarExportPayload): string {
    if (payload.method !== 'REQUEST' && payload.method !== 'CANCEL') {
      throw new ValidationException(
        'Стратегия приглашений поддерживает только методы REQUEST и CANCEL',
        { method: payload.method },
        ErrorCodes.VALIDATION,
      );
    }

    if (payload.events.length !== 1) {
      throw new ValidationException(
        'Календарное приглашение должно содержать ровно одно событие',
        { eventsCount: payload.events.length },
        ErrorCodes.VALIDATION,
      );
    }

    const event = payload.events[0] as ICalendarVEvent;
    const status = payload.method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED';
    const eventLines = buildVEventLines({ ...event, status });

    return buildCalendarLines(
      {
        calendarName: payload.calendarName,
        method: payload.method,
      },
      eventLines,
    );
  }
}
