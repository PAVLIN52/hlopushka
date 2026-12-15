import { Stage, TaskType } from '@hlopushka/shared';

import { ErrorCodes } from '@/core/exceptions';

import { DeadlineIterator } from './deadline.iterator';
import { ITaskLike } from './task-like.interface';

describe('DeadlineIterator', () => {
  const now = new Date('2026-12-04T12:00:00Z');
  const task = (id: string, deadline: string | null, stage = Stage.IN_PROGRESS): ITaskLike => ({
    id,
    type: TaskType.EDITING,
    stage,
    deadline: deadline === null ? null : new Date(deadline),
  });
  const first = task('first', '2026-12-03T11:00:00Z');
  const second = task('second', '2026-12-04T11:00:00Z', Stage.REVISIONS);

  it('обходит просроченные задачи по возрастанию дедлайна', () => {
    const iterator = new DeadlineIterator(
      [
        second,
        task('no-deadline', null),
        task('done', '2026-12-01T10:00:00Z', Stage.DONE),
        task('future', '2026-12-04T13:00:00Z'),
        task('due-now', now.toISOString()),
        first,
      ],
      now,
    );

    const result: ITaskLike[] = [];
    for (const item of iterator) result.push(item);
    expect(result).toEqual([first, second]);
  });

  it('различает пустую и исчерпанную очередь и сбрасывает позицию', () => {
    const empty = new DeadlineIterator([task('future', '2026-12-04T13:00:00Z')], now);
    expect(empty.hasNext()).toBe(false);
    expect(() => empty.next()).toThrow(
      expect.objectContaining({ code: ErrorCodes.ITERATOR_EMPTY }),
    );

    const iterator = new DeadlineIterator([second, first], now);
    expect(iterator.next()).toBe(first);
    expect([...iterator]).toEqual([second]);
    expect(() => iterator.next()).toThrow(
      expect.objectContaining({ code: ErrorCodes.ITERATOR_EXHAUSTED }),
    );

    iterator.reset();
    expect([...iterator]).toEqual([first, second]);
  });
});
