import { ErrorCodes, ValidationException } from '@/core/exceptions';

import {
  escapeIcsText,
  foldIcsLine,
  formatDateOnly,
  formatUtcDateTime,
  ICalendarVEvent,
  ICS_PRODID,
} from './calendar-export.strategy';
import { CalendarExporter } from './calendar-exporter';
import { IcsFeedExportStrategy } from './ics-feed-export.strategy';
import { IcsInviteExportStrategy } from './ics-invite-export.strategy';

describe('Стратегии экспорта календаря RFC 5545 (Strategy)', () => {
  const dtstamp = new Date('2026-12-07T10:00:00Z');

  const createEvent = (overrides: Partial<ICalendarVEvent> = {}): ICalendarVEvent => ({
    uid: 'event-1@hlopushka',
    summary: 'Съёмка в павильоне',
    description: 'Сбор группы у входа',
    location: 'Павильон 4, Москва',
    startAt: new Date('2026-12-10T09:00:00Z'),
    endAt: new Date('2026-12-10T18:00:00Z'),
    allDay: false,
    sequence: 0,
    dtstamp,
    ...overrides,
  });

  const unfoldIcs = (ics: string): string => ics.replace(/\r\n /g, '');

  describe('Чистые утилиты RFC 5545', () => {
    it('форматирует UTC дату-время и дату без времени', () => {
      const date = new Date('2026-01-05T07:08:09Z');
      expect(formatUtcDateTime(date)).toBe('20260105T070809Z');
      expect(formatDateOnly(date)).toBe('20260105');
    });

    it('экранирует спецсимволы и переносы строк по RFC 5545', () => {
      const raw = 'Павильон \\№1; сцена, дубль 2\r\nВторая строка\nТретья\rЧетвёртая';
      expect(escapeIcsText(raw)).toBe(
        'Павильон \\\\№1\\; сцена\\, дубль 2\\nВторая строка\\nТретья\\nЧетвёртая',
      );
    });

    it('сворачивает длинные строки с кириллицей и эмодзи по 75 байт UTF-8 без разрыва символов', () => {
      const longLine =
        'SUMMARY:Очень длинное название съёмочной смены в павильоне «Хлопушка» 🎬 с декорациями и светом';
      const folded = foldIcsLine(longLine);
      const segments = folded.split('\r\n');

      expect(segments.length).toBeGreaterThan(1);
      for (const [idx, segment] of segments.entries()) {
        expect(Buffer.byteLength(segment, 'utf8')).toBeLessThanOrEqual(75);
        if (idx > 0) {
          expect(segment.startsWith(' ')).toBe(true);
        }
      }
      expect(unfoldIcs(folded)).toBe(longLine);
    });
  });

  describe('IcsFeedExportStrategy', () => {
    const feedStrategy = new IcsFeedExportStrategy();

    it('генерирует валидный пустой фид с обязательными заголовками RFC 5545', () => {
      const ics = feedStrategy.export({
        calendarName: 'Хлопушка; смены, дедлайны',
        method: 'PUBLISH',
        events: [],
      });

      expect(ics.endsWith('\r\n')).toBe(true);
      expect(ics).toContain('BEGIN:VCALENDAR\r\n');
      expect(ics).toContain('VERSION:2.0\r\n');
      expect(ics).toContain(`PRODID:${ICS_PRODID}\r\n`);
      expect(ics).toContain('CALSCALE:GREGORIAN\r\n');
      expect(ics).toContain('METHOD:PUBLISH\r\n');
      expect(ics).toContain('X-WR-CALNAME:Хлопушка\\; смены\\, дедлайны\r\n');
      expect(ics).toContain('END:VCALENDAR\r\n');
      expect(ics).not.toContain('BEGIN:VEVENT');
    });

    it('сортирует события хронологически с помощью CalendarEventIterator', () => {
      const later = createEvent({
        uid: 'event-later@hlopushka',
        summary: 'Поздняя смена',
        startAt: new Date('2026-12-12T10:00:00Z'),
        endAt: new Date('2026-12-12T14:00:00Z'),
      });
      const earlier = createEvent({
        uid: 'event-earlier@hlopushka',
        summary: 'Ранняя смена',
        startAt: new Date('2026-12-09T08:00:00Z'),
        endAt: new Date('2026-12-09T12:00:00Z'),
      });
      const middle = createEvent({
        uid: 'event-middle@hlopushka',
        summary: 'Средняя смена',
        startAt: new Date('2026-12-10T09:00:00Z'),
        endAt: new Date('2026-12-10T11:00:00Z'),
      });

      const ics = feedStrategy.export({
        calendarName: 'Мои смены',
        method: 'PUBLISH',
        events: [later, earlier, middle],
      });

      const earlierIdx = ics.indexOf('UID:event-earlier@hlopushka');
      const middleIdx = ics.indexOf('UID:event-middle@hlopushka');
      const laterIdx = ics.indexOf('UID:event-later@hlopushka');

      expect(earlierIdx).toBeGreaterThan(-1);
      expect(middleIdx).toBeGreaterThan(earlierIdx);
      expect(laterIdx).toBeGreaterThan(middleIdx);
    });

    it('корректно вычисляет исключительный DTEND;VALUE=DATE для allDay-событий', () => {
      const sameDayMidnight = createEvent({
        uid: 'allday-same-midnight@hlopushka',
        allDay: true,
        startAt: new Date('2026-12-10T00:00:00Z'),
        endAt: new Date('2026-12-10T00:00:00Z'),
      });
      const sameDayLateTime = createEvent({
        uid: 'allday-same-late@hlopushka',
        allDay: true,
        startAt: new Date('2026-12-11T09:00:00Z'),
        endAt: new Date('2026-12-11T23:59:59Z'),
      });
      const nextDayExactMidnight = createEvent({
        uid: 'allday-next-midnight@hlopushka',
        allDay: true,
        startAt: new Date('2026-12-12T00:00:00Z'),
        endAt: new Date('2026-12-13T00:00:00Z'),
      });
      const multiDayInclusive = createEvent({
        uid: 'allday-multiday-inclusive@hlopushka',
        allDay: true,
        startAt: new Date('2026-12-14T00:00:00Z'),
        endAt: new Date('2026-12-16T18:00:00Z'),
      });
      const multiDayExclusiveMidnight = createEvent({
        uid: 'allday-multiday-exclusive@hlopushka',
        allDay: true,
        startAt: new Date('2026-12-20T00:00:00Z'),
        endAt: new Date('2026-12-23T00:00:00Z'),
      });

      const ics = feedStrategy.export({
        calendarName: 'Смены',
        method: 'PUBLISH',
        events: [
          sameDayMidnight,
          sameDayLateTime,
          nextDayExactMidnight,
          multiDayInclusive,
          multiDayExclusiveMidnight,
        ],
      });

      expect(ics).toContain('DTSTART;VALUE=DATE:20261210\r\nDTEND;VALUE=DATE:20261211\r\n');
      expect(ics).toContain('DTSTART;VALUE=DATE:20261211\r\nDTEND;VALUE=DATE:20261212\r\n');
      expect(ics).toContain('DTSTART;VALUE=DATE:20261212\r\nDTEND;VALUE=DATE:20261213\r\n');
      expect(ics).toContain('DTSTART;VALUE=DATE:20261214\r\nDTEND;VALUE=DATE:20261217\r\n');
      expect(ics).toContain('DTSTART;VALUE=DATE:20261220\r\nDTEND;VALUE=DATE:20261223\r\n');
    });

    it('экранирует спецсимволы и переносы строк в описании, названии и локации', () => {
      const event = createEvent({
        summary: 'Смена; свет, камера\\мотор',
        location: 'Москва, ул. Правды; корп. 2\\А',
        description: 'Строка 1, часть; тест\\1\r\nСтрока 2\nСтрока 3',
      });

      const ics = unfoldIcs(
        feedStrategy.export({
          calendarName: 'Хлопушка',
          method: 'PUBLISH',
          events: [event],
        }),
      );

      expect(ics).toContain('SUMMARY:Смена\\; свет\\, камера\\\\мотор\r\n');
      expect(ics).toContain('LOCATION:Москва\\, ул. Правды\\; корп. 2\\\\А\r\n');
      expect(ics).toContain('DESCRIPTION:Строка 1\\, часть\\; тест\\\\1\\nСтрока 2\\nСтрока 3\r\n');
    });

    it('блокирует CRLF-инъекции в протокольных полях uid, organizer.email и attendee.email', () => {
      const dangerousCases: Partial<ICalendarVEvent>[] = [
        { uid: 'evt-1\r\nSTATUS:CANCELLED' },
        { organizer: { name: 'Руководитель', email: 'head@studio.ru\r\nX-BAD:1' } },
        {
          attendees: [
            { name: 'Аня', email: 'anya@studio.ru\nEND:VEVENT', partstat: 'ACCEPTED' },
          ],
        },
      ];

      for (const overrides of dangerousCases) {
        expect(() =>
          feedStrategy.export({
            calendarName: 'Хлопушка',
            method: 'PUBLISH',
            events: [createEvent(overrides)],
          }),
        ).toThrow(ValidationException);
      }
    });

    it('нормализует CR/LF в пробелы для отображаемых полей без выброса ValidationException', () => {
      const ics = unfoldIcs(
        feedStrategy.export({
          calendarName: 'Хлопушка\r\nX-CAL-INJECTED:1',
          method: 'PUBLISH',
          events: [
            createEvent({
              summary: 'Смена\r\nATTENDEE:mailto:evil@example.com',
              location: 'Павильон 1\nX-INJECTED:1',
              organizer: { name: 'Иван\r\nПетров', email: 'head@studio.ru' },
              attendees: [
                { name: 'Аня\n\rСмирнова', email: 'anya@studio.ru', partstat: 'ACCEPTED' },
              ],
            }),
          ],
        }),
      );

      const lines = ics.split('\r\n');
      expect(lines).toContain('X-WR-CALNAME:Хлопушка X-CAL-INJECTED:1');
      expect(lines).toContain('SUMMARY:Смена ATTENDEE:mailto:evil@example.com');
      expect(lines).toContain('LOCATION:Павильон 1 X-INJECTED:1');
      expect(lines).toContain('ORGANIZER;CN="Иван Петров":mailto:head@studio.ru');
      expect(lines).toContain(
        'ATTENDEE;CN="Аня Смирнова";RSVP=TRUE;PARTSTAT=ACCEPTED:mailto:anya@studio.ru',
      );
      expect(lines).not.toContain('X-CAL-INJECTED:1');
      expect(lines).not.toContain('ATTENDEE:mailto:evil@example.com');
      expect(lines).not.toContain('X-INJECTED:1');
    });
  });

  describe('IcsInviteExportStrategy и CalendarExporter', () => {
    const inviteStrategy = new IcsInviteExportStrategy();

    const inviteEvent = createEvent({
      uid: 'event-42@hlopushka',
      sequence: 2,
      organizer: { name: 'Иван "Шеф" Петров', email: 'head@hlopushka.local' },
      attendees: [
        { name: 'Аня Смирнова', email: 'anya@hlopushka.local', partstat: 'ACCEPTED' },
        { name: 'Боря Волков', email: 'borya@hlopushka.local', partstat: 'NEEDS-ACTION' },
        { name: 'Вера Ким', email: 'vera@hlopushka.local', partstat: 'DECLINED' },
      ],
    });

    it('формирует METHOD:REQUEST с STATUS:CONFIRMED, SEQUENCE, ORGANIZER и ATTENDEE', () => {
      const ics = unfoldIcs(
        inviteStrategy.export({
          calendarName: 'Реклама кофе',
          method: 'REQUEST',
          events: [inviteEvent],
        }),
      );

      expect(ics).toContain('METHOD:REQUEST\r\n');
      expect(ics).toContain('UID:event-42@hlopushka\r\n');
      expect(ics).toContain('SEQUENCE:2\r\n');
      expect(ics).toContain('STATUS:CONFIRMED\r\n');
      expect(ics).toContain('DTSTART:20261210T090000Z\r\n');
      expect(ics).toContain('DTEND:20261210T180000Z\r\n');
      expect(ics).toContain('ORGANIZER;CN="Иван \'Шеф\' Петров":mailto:head@hlopushka.local\r\n');
      expect(ics).toContain(
        'ATTENDEE;CN="Аня Смирнова";RSVP=TRUE;PARTSTAT=ACCEPTED:mailto:anya@hlopushka.local\r\n',
      );
      expect(ics).toContain(
        'ATTENDEE;CN="Боря Волков";RSVP=TRUE;PARTSTAT=NEEDS-ACTION:mailto:borya@hlopushka.local\r\n',
      );
      expect(ics).toContain(
        'ATTENDEE;CN="Вера Ким";RSVP=TRUE;PARTSTAT=DECLINED:mailto:vera@hlopushka.local\r\n',
      );
    });

    it('формирует METHOD:CANCEL с STATUS:CANCELLED и актуальным SEQUENCE', () => {
      const ics = unfoldIcs(
        inviteStrategy.export({
          calendarName: 'Реклама кофе',
          method: 'CANCEL',
          events: [{ ...inviteEvent, sequence: 3, status: 'CONFIRMED' }],
        }),
      );

      expect(ics).toContain('METHOD:CANCEL\r\n');
      expect(ics).toContain('STATUS:CANCELLED\r\n');
      expect(ics).toContain('SEQUENCE:3\r\n');
    });

    it('выбрасывает ValidationException при невалидном method, количестве событий или времени', () => {
      expect(() =>
        inviteStrategy.export({
          calendarName: 'Календарь',
          method: 'PUBLISH',
          events: [inviteEvent],
        }),
      ).toThrow(expect.objectContaining({ code: ErrorCodes.VALIDATION }));

      expect(() =>
        inviteStrategy.export({
          calendarName: 'Календарь',
          method: 'REQUEST',
          events: [],
        }),
      ).toThrow(expect.objectContaining({ code: ErrorCodes.VALIDATION }));

      expect(() =>
        inviteStrategy.export({
          calendarName: 'Календарь',
          method: 'REQUEST',
          events: [inviteEvent, createEvent({ uid: 'event-43@hlopushka' })],
        }),
      ).toThrow(expect.objectContaining({ code: ErrorCodes.VALIDATION }));

      expect(() =>
        inviteStrategy.export({
          calendarName: 'Календарь',
          method: 'REQUEST',
          events: [
            createEvent({
              allDay: false,
              startAt: new Date('2026-12-10T18:00:00Z'),
              endAt: new Date('2026-12-10T18:00:00Z'),
            }),
          ],
        }),
      ).toThrow(expect.objectContaining({ code: ErrorCodes.EVENT_TIME_INVALID }));

      expect(() =>
        inviteStrategy.export({
          calendarName: 'Календарь',
          method: 'REQUEST',
          events: [createEvent({ sequence: -1 })],
        }),
      ).toThrow(expect.objectContaining({ code: ErrorCodes.VALIDATION }));
    });

    it('CalendarExporter переключает стратегии на лету через setStrategy()', () => {
      const exporter = new CalendarExporter(new IcsFeedExportStrategy());
      const feedIcs = exporter.build({
        calendarName: 'Фид',
        method: 'PUBLISH',
        events: [inviteEvent],
      });
      expect(feedIcs).toContain('METHOD:PUBLISH\r\n');

      exporter.setStrategy(inviteStrategy);
      const inviteIcs = exporter.build({
        calendarName: 'Инвайт',
        method: 'REQUEST',
        events: [inviteEvent],
      });
      expect(inviteIcs).toContain('METHOD:REQUEST\r\n');
      expect(inviteIcs).toContain('STATUS:CONFIRMED\r\n');
    });
  });
});
