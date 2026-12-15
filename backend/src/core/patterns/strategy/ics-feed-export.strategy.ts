import { CalendarEventIterator, IChronologicalItem } from '@/core/iterators';

import {
  buildCalendarLines,
  buildVEventLines,
  ICalendarExportPayload,
  ICalendarExportStrategy,
  ICalendarVEvent,
} from './calendar-export.strategy';

interface IChronologicalVEvent extends IChronologicalItem {
  readonly event: ICalendarVEvent;
}

/**
 * Паттерн Strategy. Стратегия генерации персонального `.ics`-фида (`METHOD:PUBLISH`)
 * для подписки по `webcal://` в Apple Calendar и Google Calendar.
 *
 * Перед сериализацией упорядочивает события хронологически через `CalendarEventIterator`.
 */
export class IcsFeedExportStrategy implements ICalendarExportStrategy {
  /** Сериализует календарный фид в формате RFC 5545 с методом `PUBLISH`. */
  public export(payload: ICalendarExportPayload): string {
    const iterator = new CalendarEventIterator<IChronologicalVEvent>(
      payload.events.map((event) => ({
        id: event.uid,
        startAt: event.startAt,
        endAt: event.endAt,
        event,
      })),
    );

    const eventLines: string[] = [];
    for (const item of iterator) {
      eventLines.push(...buildVEventLines(item.event));
    }

    return buildCalendarLines(
      {
        calendarName: payload.calendarName,
        method: 'PUBLISH',
      },
      eventLines,
    );
  }
}
