import { ErrorCodes, ValidationException } from '@/core/exceptions';

/** Поддерживаемые методы iTIP/iCalendar (RFC 5545 / RFC 5546). */
export type CalendarMethod = 'PUBLISH' | 'REQUEST' | 'CANCEL';

/** Идентификатор генератора `.ics`-файлов Хлопушки. */
export const ICS_PRODID = '-//Hlopushka//Calendar 1.0//RU';

const ICS_CRLF = '\r\n';
const ICS_MAX_LINE_OCTETS = 75;

/** Организатор календарного события (поле `ORGANIZER`). */
export interface ICalendarOrganizer {
  readonly name: string;
  readonly email: string;
}

/** Участник календарного события (поле `ATTENDEE`). */
export interface ICalendarAttendee {
  readonly name: string;
  readonly email: string;
  readonly partstat: 'NEEDS-ACTION' | 'ACCEPTED' | 'DECLINED';
}

/** Описание одного компонента `VEVENT` для сериализации в RFC 5545. */
export interface ICalendarVEvent {
  readonly uid: string;
  readonly summary: string;
  readonly description?: string | null;
  readonly location?: string | null;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly allDay: boolean;
  readonly sequence: number;
  readonly dtstamp?: Date;
  readonly organizer?: ICalendarOrganizer;
  readonly attendees?: readonly ICalendarAttendee[];
  readonly status?: 'CONFIRMED' | 'CANCELLED';
}

/** Входные данные для стратегий экспорта календаря. */
export interface ICalendarExportPayload {
  readonly calendarName: string;
  readonly method: CalendarMethod;
  readonly events: readonly ICalendarVEvent[];
}

/**
 * Паттерн Strategy. Общий интерфейс стратегий сериализации календаря в формат RFC 5545 (`.ics`).
 */
export interface ICalendarExportStrategy {
  /** Формирует валидный документ `text/calendar` (RFC 5545) по переданным данным. */
  export(payload: ICalendarExportPayload): string;
}

/** Заголовок компонента `VCALENDAR` для сборки итогового документа. */
export interface ICalendarHeader {
  readonly calendarName: string;
  readonly method: CalendarMethod;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function assertValidDate(date: Date, field: string): void {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new ValidationException(
      'Некорректная дата события календаря',
      { field },
      ErrorCodes.EVENT_TIME_INVALID,
    );
  }
}

function assertNoCrlf(value: string, field: string): void {
  if (/[\r\n]/.test(value)) {
    throw new ValidationException(
      'Поле календаря не должно содержать переносы строк (защита от CRLF-инъекции)',
      { field },
      ErrorCodes.VALIDATION,
    );
  }
}

function addUtcDays(date: Date, days: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}

function isUtcMidnight(date: Date): boolean {
  return (
    date.getUTCHours() === 0 &&
    date.getUTCMinutes() === 0 &&
    date.getUTCSeconds() === 0 &&
    date.getUTCMilliseconds() === 0
  );
}

function resolveAllDayEndDate(startAt: Date, endAt: Date): string {
  const startDay = formatDateOnly(startAt);
  const endDay = formatDateOnly(endAt);

  if (endDay <= startDay) {
    return formatDateOnly(addUtcDays(startAt, 1));
  }

  if (isUtcMidnight(endAt)) {
    return endDay;
  }

  return formatDateOnly(addUtcDays(endAt, 1));
}

/** Нормализует переводы строк в однострочных отображаемых полях (защита от CRLF-инъекции без отказа экспорта). */
export function normalizeIcsSingleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ');
}

function escapeParamValue(value: string): string {
  return normalizeIcsSingleLine(value).replace(/"/g, "'");
}

function getCodePointUtf8Bytes(char: string): number {
  const codePoint = char.codePointAt(0) ?? 0;
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

/**
 * Форматирует дату и время в UTC-формате RFC 5545 (`YYYYMMDDTHHMMSSZ`).
 */
export function formatUtcDateTime(date: Date): string {
  assertValidDate(date, 'date');
  return (
    `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}` +
    `T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}Z`
  );
}

/**
 * Форматирует календарную дату в UTC-формате RFC 5545 `DATE` (`YYYYMMDD`).
 */
export function formatDateOnly(date: Date): string {
  assertValidDate(date, 'date');
  return `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}`;
}

/**
 * Экранирует текст по правилам RFC 5545 §3.3.11:
 * `\` → `\\`, `;` → `\;`, `,` → `\,`, переводы строк `\r\n`/`\r`/`\n` → литерал `\n`.
 */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/**
 * Выполняет сворачивание строки (line folding, RFC 5545 §3.1) по ограничению 75 октетов UTF-8.
 * Не разрывает многобайтовые символы (кириллица, эмодзи); продолжение начинается с `\r\n `.
 */
export function foldIcsLine(line: string): string {
  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;

  for (const char of line) {
    const charBytes = getCodePointUtf8Bytes(char);
    if (currentBytes > 0 && currentBytes + charBytes > ICS_MAX_LINE_OCTETS) {
      chunks.push(current);
      current = ` ${char}`;
      currentBytes = 1 + charBytes;
    } else {
      current += char;
      currentBytes += charBytes;
    }
  }

  if (current.length > 0 || chunks.length === 0) {
    chunks.push(current);
  }

  return chunks.join(ICS_CRLF);
}

/**
 * Формирует несвёрнутые строки одного компонента `VEVENT` по RFC 5545.
 *
 * Правило `DTEND;VALUE=DATE` для событий на весь день (`allDay: true`):
 * - если `formatDateOnly(endAt) <= formatDateOnly(startAt)`, `DTEND` равен `startAt + 1 день`;
 * - иначе, если `endAt` указывает ровно на `00:00:00Z` более позднего дня (исключительная граница),
 *   используется дата `endAt` без сдвига;
 * - иначе к дате `endAt` прибавляется `+1 день` для перевода включительной даты в исключительную.
 */
export function buildVEventLines(
  event: ICalendarVEvent,
  defaultStatus?: 'CONFIRMED' | 'CANCELLED',
): string[] {
  assertNoCrlf(event.uid, 'uid');
  if (event.uid.trim().length === 0) {
    throw new ValidationException('UID события не может быть пустым', { uid: event.uid }, ErrorCodes.VALIDATION);
  }

  const normalizedSummary = normalizeIcsSingleLine(event.summary);
  const normalizedLocation =
    event.location !== undefined && event.location !== null
      ? normalizeIcsSingleLine(event.location)
      : null;

  assertValidDate(event.startAt, 'startAt');
  assertValidDate(event.endAt, 'endAt');

  if (!event.allDay && event.endAt.getTime() <= event.startAt.getTime()) {
    throw new ValidationException(
      'Время окончания события должно быть позже времени начала',
      { uid: event.uid, startAt: event.startAt, endAt: event.endAt },
      ErrorCodes.EVENT_TIME_INVALID,
    );
  }

  if (!Number.isInteger(event.sequence) || event.sequence < 0) {
    throw new ValidationException(
      'Поле SEQUENCE должно быть неотрицательным целым числом',
      { uid: event.uid, sequence: event.sequence },
      ErrorCodes.VALIDATION,
    );
  }

  const dtstamp = event.dtstamp ?? new Date();
  assertValidDate(dtstamp, 'dtstamp');

  const lines: string[] = [
    'BEGIN:VEVENT',
    `UID:${event.uid}`,
    `DTSTAMP:${formatUtcDateTime(dtstamp)}`,
    `SEQUENCE:${event.sequence}`,
  ];

  if (event.allDay) {
    lines.push(`DTSTART;VALUE=DATE:${formatDateOnly(event.startAt)}`);
    lines.push(`DTEND;VALUE=DATE:${resolveAllDayEndDate(event.startAt, event.endAt)}`);
  } else {
    lines.push(`DTSTART:${formatUtcDateTime(event.startAt)}`);
    lines.push(`DTEND:${formatUtcDateTime(event.endAt)}`);
  }

  lines.push(`SUMMARY:${escapeIcsText(normalizedSummary)}`);

  if (event.description !== undefined && event.description !== null && event.description.length > 0) {
    lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`);
  }

  if (normalizedLocation !== null && normalizedLocation.length > 0) {
    lines.push(`LOCATION:${escapeIcsText(normalizedLocation)}`);
  }

  const resolvedStatus = event.status ?? defaultStatus;
  if (resolvedStatus) {
    lines.push(`STATUS:${resolvedStatus}`);
  }

  if (event.organizer) {
    assertNoCrlf(event.organizer.email, 'organizer.email');
    if (event.organizer.email.trim().length === 0) {
      throw new ValidationException(
        'Email организатора не может быть пустым',
        { uid: event.uid },
        ErrorCodes.VALIDATION,
      );
    }
    const organizerName = escapeParamValue(event.organizer.name);
    lines.push(`ORGANIZER;CN="${organizerName}":mailto:${event.organizer.email}`);
  }

  if (event.attendees) {
    for (const attendee of event.attendees) {
      assertNoCrlf(attendee.email, 'attendee.email');
      if (attendee.email.trim().length === 0) {
        throw new ValidationException(
          'Email участника не может быть пустым',
          { uid: event.uid },
          ErrorCodes.VALIDATION,
        );
      }
      const attendeeName = escapeParamValue(attendee.name);
      lines.push(
        `ATTENDEE;CN="${attendeeName}";RSVP=TRUE;PARTSTAT=${attendee.partstat}:mailto:${attendee.email}`,
      );
    }
  }

  lines.push('END:VEVENT');
  return lines;
}

/**
 * Собирает итоговый документ `VCALENDAR` с переносами `\r\n` и сворачиванием строк по 75 октетов UTF-8.
 */
export function buildCalendarLines(header: ICalendarHeader, eventLines: readonly string[]): string {
  const calendarName = normalizeIcsSingleLine(header.calendarName);

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${ICS_PRODID}`,
    'CALSCALE:GREGORIAN',
    `METHOD:${header.method}`,
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
    ...eventLines,
    'END:VCALENDAR',
  ];

  return `${lines.map((line) => foldIcsLine(line)).join(ICS_CRLF)}${ICS_CRLF}`;
}
