import { describe, expect, it } from 'vitest';

import {
  deadlineOccursOnDay,
  eventOccursOnDay,
  formatDayHeader,
  formatEventTimeRange,
  formatMonthHeading,
  formatWeekHeading,
  fromLocalInputsToIso,
  getMonthGridDays,
  getWeekDays,
  parseDateKey,
  toDateKey,
  toLocalDateInput,
  toLocalTimeInput,
} from './calendar-utils';

describe('toDateKey и parseDateKey', () => {
  it('форматирует локальную дату с ведущими нулями в YYYY-MM-DD', () => {
    expect(toDateKey(new Date(2026, 0, 5, 14, 30))).toBe('2026-01-05');
    expect(toDateKey(new Date(2026, 11, 31, 23, 59))).toBe('2026-12-31');
  });

  it('разбирает ключ YYYY-MM-DD в локальную полночь и сохраняет round-trip', () => {
    const parsed = parseDateKey('2026-12-07');
    expect(parsed.getFullYear()).toBe(2026);
    expect(parsed.getMonth()).toBe(11);
    expect(parsed.getDate()).toBe(7);
    expect(parsed.getHours()).toBe(0);
    expect(parsed.getMinutes()).toBe(0);
    expect(parsed.getSeconds()).toBe(0);
    expect(parsed.getMilliseconds()).toBe(0);
    expect(toDateKey(parsed)).toBe('2026-12-07');
  });
});

describe('getMonthGridDays', () => {
  it('возвращает 35 дней для месяца, помещающегося в 5 недель, начиная с понедельника', () => {
    // Декабрь 2026 начинается со вторника (1 дек. — Вт) и имеет 31 день → 1 + 31 = 32 ≤ 35.
    const days = getMonthGridDays(new Date(2026, 11, 15));

    expect(days).toHaveLength(35);
    expect(days[0].getDay()).toBe(1); // Понедельник
    expect(toDateKey(days[0])).toBe('2026-11-30');
    expect(toDateKey(days[days.length - 1])).toBe('2027-01-03');
    expect(days[days.length - 1].getDay()).toBe(0); // Воскресенье
  });

  it('возвращает 42 дня для месяца, требующего 6 недель', () => {
    // Ноябрь 2026 начинается с воскресенья (1 нояб. — Вс, leading = 6) и имеет 30 дней → 36 > 35.
    const days = getMonthGridDays(new Date(2026, 10, 10));

    expect(days).toHaveLength(42);
    expect(days[0].getDay()).toBe(1);
    expect(toDateKey(days[0])).toBe('2026-10-26');
    expect(toDateKey(days[days.length - 1])).toBe('2026-12-06');
  });

  it('возвращает 35 дней даже для 28-дневного февраля, начинающегося с понедельника', () => {
    // Февраль 2027 начинается с понедельника и содержит 28 дней.
    const days = getMonthGridDays(new Date(2027, 1, 1));

    expect(days).toHaveLength(35);
    expect(toDateKey(days[0])).toBe('2027-02-01');
    expect(toDateKey(days[days.length - 1])).toBe('2027-03-07');
  });
});

describe('getWeekDays', () => {
  it('возвращает 7 дней (Пн–Вс) для середины недели', () => {
    // 9 декабря 2026 — среда.
    const days = getWeekDays(new Date(2026, 11, 9, 15, 0));

    expect(days).toHaveLength(7);
    expect(days.map(toDateKey)).toEqual([
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
    ]);
    expect(days[0].getDay()).toBe(1);
    expect(days[6].getDay()).toBe(0);
  });

  it('корректно обрабатывает воскресенье как последний день недели (а не начало следующей)', () => {
    // 13 декабря 2026 — воскресенье.
    const days = getWeekDays(new Date(2026, 11, 13));

    expect(toDateKey(days[0])).toBe('2026-12-07');
    expect(toDateKey(days[6])).toBe('2026-12-13');
  });

  it('корректно переходит через границу года', () => {
    // 31 декабря 2026 — четверг.
    const days = getWeekDays(new Date(2026, 11, 31));

    expect(toDateKey(days[0])).toBe('2026-12-28');
    expect(toDateKey(days[6])).toBe('2027-01-03');
  });
});

describe('eventOccursOnDay', () => {
  it('определяет однодневную смену со временем', () => {
    const event = {
      startAt: new Date(2026, 11, 7, 10, 0).toISOString(),
      endAt: new Date(2026, 11, 7, 18, 0).toISOString(),
      allDay: false,
    };

    expect(eventOccursOnDay(event, '2026-12-06')).toBe(false);
    expect(eventOccursOnDay(event, '2026-12-07')).toBe(true);
    expect(eventOccursOnDay(event, '2026-12-08')).toBe(false);
  });

  it('определяет ночную многодневную смену на обоих днях', () => {
    const event = {
      startAt: new Date(2026, 11, 7, 22, 0).toISOString(),
      endAt: new Date(2026, 11, 8, 6, 0).toISOString(),
      allDay: false,
    };

    expect(eventOccursOnDay(event, '2026-12-06')).toBe(false);
    expect(eventOccursOnDay(event, '2026-12-07')).toBe(true);
    expect(eventOccursOnDay(event, '2026-12-08')).toBe(true);
    expect(eventOccursOnDay(event, '2026-12-09')).toBe(false);
  });

  it('не переносит событие, завершающееся ровно в полночь, на следующий день', () => {
    const event = {
      startAt: new Date(2026, 11, 7, 18, 0).toISOString(),
      endAt: new Date(2026, 11, 8, 0, 0).toISOString(),
      allDay: false,
    };

    expect(eventOccursOnDay(event, '2026-12-07')).toBe(true);
    expect(eventOccursOnDay(event, '2026-12-08')).toBe(false);
  });

  it('поддерживает события на весь день (однодневные, многодневные и с равными границами)', () => {
    const multiDay = {
      ...fromLocalInputsToIso('2026-12-07', '', '2026-12-09', '', true),
      allDay: true,
    };
    expect(eventOccursOnDay(multiDay, '2026-12-06')).toBe(false);
    expect(eventOccursOnDay(multiDay, '2026-12-07')).toBe(true);
    expect(eventOccursOnDay(multiDay, '2026-12-08')).toBe(true);
    expect(eventOccursOnDay(multiDay, '2026-12-09')).toBe(true);
    expect(eventOccursOnDay(multiDay, '2026-12-10')).toBe(false);

    const sameTimestamp = new Date(2026, 11, 10, 0, 0).toISOString();
    expect(
      eventOccursOnDay({ startAt: sameTimestamp, endAt: sameTimestamp, allDay: true }, '2026-12-10'),
    ).toBe(true);
    expect(
      eventOccursOnDay({ startAt: sameTimestamp, endAt: sameTimestamp, allDay: true }, '2026-12-11'),
    ).toBe(false);
  });

  it('возвращает false для некорректных дат', () => {
    expect(
      eventOccursOnDay({ startAt: 'invalid', endAt: '2026-12-07T18:00:00.000Z', allDay: false }, '2026-12-07'),
    ).toBe(false);
  });
});

describe('deadlineOccursOnDay', () => {
  it('сравнивает дедлайн с локальным днём', () => {
    const deadlineIso = new Date(2026, 11, 7, 18, 0).toISOString();

    expect(deadlineOccursOnDay(deadlineIso, '2026-12-07')).toBe(true);
    expect(deadlineOccursOnDay(deadlineIso, '2026-12-08')).toBe(false);
    expect(deadlineOccursOnDay('not-a-date', '2026-12-07')).toBe(false);
  });
});

describe('formatEventTimeRange', () => {
  it('возвращает «Весь день» для allDay-события', () => {
    expect(
      formatEventTimeRange({
        startAt: new Date(2026, 11, 7, 0, 0).toISOString(),
        endAt: new Date(2026, 11, 7, 23, 59).toISOString(),
        allDay: true,
      }),
    ).toBe('Весь день');
  });

  it('форматирует интервал времени в формате HH:MM–HH:MM', () => {
    expect(
      formatEventTimeRange({
        startAt: new Date(2026, 11, 7, 10, 0).toISOString(),
        endAt: new Date(2026, 11, 7, 18, 0).toISOString(),
        allDay: false,
      }),
    ).toBe('10:00–18:00');
  });

  it('возвращает пустую строку для невалидных дат', () => {
    expect(formatEventTimeRange({ startAt: 'bad', endAt: 'bad', allDay: false })).toBe('');
  });
});

describe('formatMonthHeading, formatWeekHeading и formatDayHeader', () => {
  it('форматирует заголовок месяца с заглавной буквы', () => {
    expect(formatMonthHeading(new Date(2026, 11, 7))).toBe('Декабрь 2026');
    expect(formatMonthHeading(new Date(2027, 0, 15))).toBe('Январь 2027');
  });

  it('форматирует заголовок недели внутри месяца, между месяцами и между годами', () => {
    expect(formatWeekHeading([])).toBe('');
    expect(formatWeekHeading([new Date(2026, 11, 7)])).toBe('7 дек. 2026');
    expect(formatWeekHeading(getWeekDays(new Date(2026, 11, 9)))).toBe('7 – 13 дек. 2026');
    expect(formatWeekHeading(getWeekDays(new Date(2026, 11, 2)))).toBe('30 нояб. – 6 дек. 2026');
    expect(formatWeekHeading(getWeekDays(new Date(2026, 11, 31)))).toBe(
      '28 дек. 2026 – 3 янв. 2027',
    );
  });

  it('форматирует заголовок дня с заглавным днём недели', () => {
    expect(formatDayHeader(new Date(2026, 11, 7))).toBe('Понедельник, 7 дек.');
  });
});

describe('toLocalDateInput, toLocalTimeInput и fromLocalInputsToIso', () => {
  it('преобразует ISO-дату в локальные значения input[type=date] и input[type=time]', () => {
    const iso = new Date(2026, 11, 7, 9, 5).toISOString();

    expect(toLocalDateInput(iso)).toBe('2026-12-07');
    expect(toLocalTimeInput(iso)).toBe('09:05');
    expect(toLocalDateInput('invalid')).toBe('');
    expect(toLocalTimeInput('invalid')).toBe('');
  });

  it('собирает ISO-интервал из локальных полей для обычной смены', () => {
    const { startAt, endAt } = fromLocalInputsToIso(
      '2026-12-07',
      '10:30',
      '2026-12-07',
      '18:45',
      false,
    );

    expect(toLocalDateInput(startAt)).toBe('2026-12-07');
    expect(toLocalTimeInput(startAt)).toBe('10:30');
    expect(toLocalDateInput(endAt)).toBe('2026-12-07');
    expect(toLocalTimeInput(endAt)).toBe('18:45');
    expect(new Date(endAt).getTime()).toBeGreaterThan(new Date(startAt).getTime());
  });

  it('собирает ISO-интервал с 00:00 по 23:59:59.999 для allDay-события', () => {
    const { startAt, endAt } = fromLocalInputsToIso(
      '2026-12-07',
      '10:30',
      '2026-12-08',
      '18:45',
      true,
    );

    const start = new Date(startAt);
    const end = new Date(endAt);

    expect(toLocalDateInput(startAt)).toBe('2026-12-07');
    expect(toLocalTimeInput(startAt)).toBe('00:00');
    expect(toLocalDateInput(endAt)).toBe('2026-12-08');
    expect(toLocalTimeInput(endAt)).toBe('23:59');
    expect(start.getSeconds()).toBe(0);
    expect(start.getMilliseconds()).toBe(0);
    expect(end.getSeconds()).toBe(59);
    expect(end.getMilliseconds()).toBe(999);
  });

  it('использует startDate как endDate, если endDate не передан для allDay', () => {
    const { startAt, endAt } = fromLocalInputsToIso('2026-12-07', '', '', '', true);

    expect(toLocalDateInput(startAt)).toBe('2026-12-07');
    expect(toLocalDateInput(endAt)).toBe('2026-12-07');
    expect(new Date(endAt).getTime()).toBeGreaterThan(new Date(startAt).getTime());
  });
});
