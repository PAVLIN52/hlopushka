import { Stage, STAGE_ORDER } from '@hlopushka/shared';

import { ErrorCodes } from '@/core/exceptions';

import { StageIterator } from './stage.iterator';

describe('StageIterator', () => {
  it.each(STAGE_ORDER)('обходит этапы в обе стороны от %s', (stage) => {
    const index = STAGE_ORDER.indexOf(stage);
    expect([...new StageIterator(stage, 'forward')]).toEqual(STAGE_ORDER.slice(index));
    expect([...new StageIterator(stage, 'backward')]).toEqual(
      STAGE_ORDER.slice(0, index + 1).reverse(),
    );
  });

  it('сбрасывает позицию и различает конец и начало обхода', () => {
    const iterator = new StageIterator(Stage.SOUND, 'forward');
    expect(iterator.next()).toBe(Stage.SOUND);
    expect(iterator.hasNext()).toBe(true);
    expect(iterator.next()).toBe(Stage.DELIVERY);
    expect(iterator.hasNext()).toBe(false);
    expect(() => iterator.next()).toThrow(
      expect.objectContaining({ code: ErrorCodes.ITERATOR_EXHAUSTED }),
    );

    iterator.reset();
    expect([...iterator]).toEqual([Stage.SOUND, Stage.DELIVERY]);
  });
});
