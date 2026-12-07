import type { ProjectEventDto } from '@hlopushka/shared';

/** Режим отображения календаря. */
export type CalendarViewMode = 'month' | 'week' | 'list';

const timeFormatter = new Intl.DateTimeFormat('ru-RU', {
  hour: '2-digit',
  minute: '2-digit',
});

const monthLongFormatter = new Intl.DateTimeFormat('ru-RU', {
  month: 'long',
});

const dayMonthShortFormatter = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
});

const weekdayLongFormatter = new Intl.DateTimeFormat('ru-RU', {
  weekday: 'long',
});

function capitalize(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** Преобразует `Date` в ключ локальной даты `YYYY-MM-DD`. */
export function toDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Разбирает ключ даты `YYYY-MM-DD` в локальную полночь `Date`. */
export function parseDateKey(key: string): Date {
  const [yearStr, monthStr, dayStr] = key.split('-');
  return new Date(Number(yearStr), Number(monthStr) - 1, Number(dayStr));
}

/** Возвращает сетку дней месяца (35 или 42 дня), начиная с понедельника. */
export function getMonthGridDays(anchorDate: Date): Date[] {
  const year = anchorDate.getFullYear();
  const month = anchorDate.getMonth();
  const firstOfMonth = new Date(year, month, 1);
  const leadingDays = (firstOfMonth.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const totalDays = leadingDays + daysInMonth > 35 ? 42 : 35;

  return Array.from({ length: totalDays }, (_, index) => {
    return new Date(year, month, 1 - leadingDays + index);
  });
}

/** Возвращает 7 дней (Пн–Вс) недели, содержащей `anchorDate`. */
export function getWeekDays(anchorDate: Date): Date[] {
  const year = anchorDate.getFullYear();
  const month = anchorDate.getMonth();
  const day = anchorDate.getDate();
  const weekdayOffset = (anchorDate.getDay() + 6) % 7;

  return Array.from({ length: 7 }, (_, index) => {
    return new Date(year, month, day - weekdayOffset + index);
  });
}

/** Проверяет, пересекается ли смена/событие с локальным днём `dayKey` (`YYYY-MM-DD`). */
export function eventOccursOnDay(
  event: Pick<ProjectEventDto, 'startAt' | 'endAt' | 'allDay'>,
  dayKey: string,
): boolean {
  const start = new Date(event.startAt);
  const end = new Date(event.endAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return false;
  }

  const dayStart = parseDateKey(dayKey);
  const dayEnd = new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate() + 1);

  if (end.getTime() <= start.getTime()) {
    return start >= dayStart && start < dayEnd;
  }

  return start < dayEnd && end > dayStart;
}

/** Проверяет, приходится ли дедлайн задачи на локальный день `dayKey` (`YYYY-MM-DD`). */
export function deadlineOccursOnDay(deadlineIso: string, dayKey: string): boolean {
  const date = new Date(deadlineIso);
  if (Number.isNaN(date.getTime())) return false;
  return toDateKey(date) === dayKey;
}

/** Форматирует интервал времени события (`Весь день` или `10:00–18:00` в `ru-RU`). */
export function formatEventTimeRange(
  event: Pick<ProjectEventDto, 'startAt' | 'endAt' | 'allDay'>,
): string {
  if (event.allDay) return 'Весь день';

  const start = new Date(event.startAt);
  const end = new Date(event.endAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return '';

  return `${timeFormatter.format(start)}–${timeFormatter.format(end)}`;
}

/** Форматирует заголовок месяца (например, `Декабрь 2026`). */
export function formatMonthHeading(date: Date): string {
  return `${capitalize(monthLongFormatter.format(date))} ${date.getFullYear()}`;
}

/** Форматирует заголовок недели (например, `7 – 13 дек. 2026`). */
export function formatWeekHeading(days: Date[]): string {
  if (days.length === 0) return '';

  const first = days[0];
  const last = days[days.length - 1];

  if (days.length === 1) {
    return `${dayMonthShortFormatter.format(first)} ${first.getFullYear()}`;
  }

  if (first.getFullYear() !== last.getFullYear()) {
    return `${dayMonthShortFormatter.format(first)} ${first.getFullYear()} – ${dayMonthShortFormatter.format(last)} ${last.getFullYear()}`;
  }

  if (first.getMonth() !== last.getMonth()) {
    return `${dayMonthShortFormatter.format(first)} – ${dayMonthShortFormatter.format(last)} ${last.getFullYear()}`;
  }

  return `${first.getDate()} – ${dayMonthShortFormatter.format(last)} ${last.getFullYear()}`;
}

/** Форматирует заголовок дня (например, `Понедельник, 7 дек.`). */
export function formatDayHeader(date: Date): string {
  return `${capitalize(weekdayLongFormatter.format(date))}, ${dayMonthShortFormatter.format(date)}`;
}

/** Преобразует ISO-строку в локальное значение для `<input type="date">` (`YYYY-MM-DD`). */
export function toLocalDateInput(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return toDateKey(date);
}

/** Преобразует ISO-строку в локальное значение для `<input type="time">` (`HH:MM`). */
export function toLocalTimeInput(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

/** Собирает ISO-интервал `{ startAt, endAt }` из локальных полей даты/времени формы. */
export function fromLocalInputsToIso(
  startDate: string,
  startTime: string,
  endDate: string,
  endTime: string,
  allDay: boolean,
): { startAt: string; endAt: string } {
  const [startYear, startMonth, startDay] = startDate.split('-').map(Number);
  const effectiveEndDate = endDate || startDate;
  const [endYear, endMonth, endDay] = effectiveEndDate.split('-').map(Number);

  if (allDay) {
    const start = new Date(startYear, startMonth - 1, startDay, 0, 0, 0, 0);
    const end = new Date(endYear, endMonth - 1, endDay, 23, 59, 59, 999);
    return {
      startAt: start.toISOString(),
      endAt: end.toISOString(),
    };
  }

  const [startHour = 0, startMinute = 0] = startTime ? startTime.split(':').map(Number) : [0, 0];
  const [endHour = 0, endMinute = 0] = endTime ? endTime.split(':').map(Number) : [0, 0];

  const start = new Date(startYear, startMonth - 1, startDay, startHour, startMinute, 0, 0);
  const end = new Date(endYear, endMonth - 1, endDay, endHour, endMinute, 0, 0);

  return {
    startAt: start.toISOString(),
    endAt: end.toISOString(),
  };
}
