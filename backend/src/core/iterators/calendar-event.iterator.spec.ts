import { CustomException, ErrorCodes } from '@/core/exceptions';

import { CalendarEventIterator, IChronologicalItem } from './calendar-event.iterator';

interface IShiftItem extends IChronologicalItem {
  readonly title: string;
}

describe('CalendarEventIterator', () => {
  const shift = (id: string, start: string, end: string, title = id): IShiftItem => ({
    id,
    title,
    startAt: new Date(start),
    endAt: new Date(end),
  });

  it('сортирует события по startAt, затем по endAt, затем по id и не мутирует входной массив', () => {
    const late = shift('evt-late', '2026-12-10T14:00:00Z', '2026-12-10T18:00:00Z');
    const sameStartLonger = shift('evt-a', '2026-12-10T09:00:00Z', '2026-12-10T12:00:00Z');
    const sameStartAndEndB = shift('evt-b', '2026-12-10T09:00:00Z', '2026-12-10T11:00:00Z');
    const sameStartAndEndA = shift('evt-a-short', '2026-12-10T09:00:00Z', '2026-12-10T11:00:00Z');
    const earliest = shift('evt-first', '2026-12-09T08:00:00Z', '2026-12-09T10:00:00Z');

    const input = [late, sameStartLonger, sameStartAndEndB, sameStartAndEndA, earliest];
    const snapshot = [...input];

    const iterator = new CalendarEventIterator(input);

    expect([...iterator]).toEqual([
      earliest,
      sameStartAndEndA,
      sameStartAndEndB,
      sameStartLonger,
      late,
    ]);
    expect(input).toEqual(snapshot);
  });

  it('принимает произвольный Iterable (Set, генератор) и поддерживает for...of с текущей позиции', () => {
    const second = shift('b', '2026-12-12T10:00:00Z', '2026-12-12T12:00:00Z');
    const first = shift('a', '2026-12-11T10:00:00Z', '2026-12-11T12:00:00Z');
    const third = shift('c', '2026-12-13T10:00:00Z', '2026-12-13T12:00:00Z');

    const iterator = new CalendarEventIterator(new Set([third, first, second]));

    expect(iterator.hasNext()).toBe(true);
    expect(iterator.next()).toBe(first);

    const rest: IShiftItem[] = [];
    for (const item of iterator) {
      rest.push(item);
    }
    expect(rest).toEqual([second, third]);
    expect(iterator.hasNext()).toBe(false);
  });

  it('бросает CustomException(ITERATOR_EMPTY) для пустой коллекции', () => {
    const empty = new CalendarEventIterator<IShiftItem>([]);

    expect(empty.hasNext()).toBe(false);
    expect(() => empty.next()).toThrow(CustomException);
    expect(() => empty.next()).toThrow(
      expect.objectContaining({ code: ErrorCodes.ITERATOR_EMPTY }),
    );
  });

  it('бросает CustomException(ITERATOR_EXHAUSTED) после конца и восстанавливает обход через reset()', () => {
    const first = shift('1', '2026-12-08T08:00:00Z', '2026-12-08T09:00:00Z');
    const second = shift('2', '2026-12-08T10:00:00Z', '2026-12-08T11:00:00Z');

    const iterator = new CalendarEventIterator([second, first]);

    expect(iterator.next()).toBe(first);
    expect(iterator.next()).toBe(second);
    expect(iterator.hasNext()).toBe(false);
    expect(() => iterator.next()).toThrow(CustomException);
    expect(() => iterator.next()).toThrow(
      expect.objectContaining({ code: ErrorCodes.ITERATOR_EXHAUSTED }),
    );

    iterator.reset();
    expect(iterator.hasNext()).toBe(true);
    expect([...iterator]).toEqual([first, second]);
  });
});
