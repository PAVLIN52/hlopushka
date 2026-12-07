import { Stage, STAGE_ORDER } from '@hlopushka/shared';

import { ErrorCodes, ValidationException } from '@/core/exceptions';

import { TaskStageContext } from './task-stage.context';

const matrix: Record<Stage, readonly boolean[]> = {
  PREPRODUCTION: [true, true, true, true, true, false],
  SHOOTING: [true, true, true, true, true, false],
  EDITING: [true, true, true, true, true, false],
  COLOR: [true, true, true, true, true, true],
  SOUND: [true, true, true, true, true, true],
  DELIVERY: [true, true, true, true, true, true],
};

const cases = STAGE_ORDER.flatMap((from) =>
  STAGE_ORDER.map((to, i) => ({
    from,
    to,
    permitted: matrix[from][i],
    allowed: STAGE_ORDER.filter((stage, j) => stage !== from && matrix[from][j]),
  })),
);

describe('TaskStageContext', () => {
  it.each(cases)('проверяет переход $from → $to', ({ from, to, permitted, allowed }) => {
    const context = new TaskStageContext(from);
    if (permitted) {
      context.transitionTo(to);
      expect(context.current()).toBe(to);
    } else {
      expect(() => context.transitionTo(to)).toThrow(ValidationException);
      expect(() => context.transitionTo(to)).toThrow(
        expect.objectContaining({
          code: ErrorCodes.STAGE_TRANSITION_FORBIDDEN,
          value: { from, to, allowed },
        }),
      );
      expect(context.current()).toBe(from);
    }
  });

  it('использует правила нового состояния при следующем переходе', () => {
    const context = new TaskStageContext(Stage.PREPRODUCTION);
    context.transitionTo(Stage.SOUND);
    context.transitionTo(Stage.DELIVERY);
    context.transitionTo(Stage.COLOR);
    expect(context.current()).toBe(Stage.COLOR);
  });
});
