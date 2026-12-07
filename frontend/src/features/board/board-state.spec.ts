import { describe, expect, it } from 'vitest';

import { Priority, Stage, TaskType, type BoardDto, type TaskDto } from '@hlopushka/shared';

import { applyBoardEvent } from './use-board-socket';
import { applyServerMove } from './use-move-task';

function makeTask(overrides: Partial<TaskDto> = {}): TaskDto {
  return {
    id: 'task-1',
    projectId: 'proj-1',
    title: 'Съёмка сцены',
    description: null,
    type: TaskType.SHOOTING,
    stage: Stage.SHOOTING,
    priority: Priority.MEDIUM,
    rank: 'a0',
    deadline: null,
    isOverdue: false,
    assignee: { id: 'user-1', name: 'Оператор' },
    version: 3,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeBoard(tasks: TaskDto[]): BoardDto {
  return {
    columns: [
      { stage: Stage.PREPRODUCTION, tasks: tasks.filter((t) => t.stage === Stage.PREPRODUCTION) },
      { stage: Stage.SHOOTING, tasks: tasks.filter((t) => t.stage === Stage.SHOOTING) },
      { stage: Stage.EDITING, tasks: tasks.filter((t) => t.stage === Stage.EDITING) },
      { stage: Stage.COLOR, tasks: tasks.filter((t) => t.stage === Stage.COLOR) },
      { stage: Stage.SOUND, tasks: tasks.filter((t) => t.stage === Stage.SOUND) },
      { stage: Stage.DELIVERY, tasks: tasks.filter((t) => t.stage === Stage.DELIVERY) },
    ],
    overdue: [],
    history: { canUndo: true, canRedo: false },
  };
}

describe('applyBoardEvent (member.removed)', () => {
  it('сбрасывает исполнителя и увеличивает version у затронутых задач', () => {
    const affected = makeTask({ id: 'task-1', assignee: { id: 'user-1', name: 'А' }, version: 3 });
    const unaffected = makeTask({ id: 'task-2', assignee: { id: 'user-2', name: 'Б' }, version: 5 });
    const board = makeBoard([affected, unaffected]);

    const { board: next } = applyBoardEvent(board, {
      type: 'member.removed',
      projectId: 'proj-1',
      payload: { userId: 'user-1' },
      emittedAt: '2026-01-01T00:00:01.000Z',
    });

    const shooting = next.columns.find((c) => c.stage === Stage.SHOOTING)!.tasks;
    expect(shooting.find((t) => t.id === 'task-1')).toMatchObject({ assignee: null, version: 4 });
    expect(shooting.find((t) => t.id === 'task-2')).toMatchObject({
      assignee: { id: 'user-2', name: 'Б' },
      version: 5,
    });
  });
});

describe('applyServerMove', () => {
  it('не перезаписывает history, если пришёл устаревший ответ с меньшей версией задачи', () => {
    const currentTask = makeTask({ id: 'task-1', stage: Stage.EDITING, version: 6 });
    const board = makeBoard([currentTask]);

    const next = applyServerMove(board, {
      task: makeTask({ id: 'task-1', stage: Stage.SHOOTING, version: 4 }),
      history: { canUndo: false, canRedo: true },
    });

    expect(next).toBe(board);
    expect(next.history).toEqual({ canUndo: true, canRedo: false });
  });

  it('применяет перемещение и обновляет history для актуальной версии', () => {
    const currentTask = makeTask({ id: 'task-1', stage: Stage.SHOOTING, version: 3 });
    const board = makeBoard([currentTask]);

    const next = applyServerMove(board, {
      task: makeTask({ id: 'task-1', stage: Stage.EDITING, version: 4 }),
      history: { canUndo: true, canRedo: true },
    });

    expect(next.columns.find((c) => c.stage === Stage.SHOOTING)!.tasks).toHaveLength(0);
    expect(next.columns.find((c) => c.stage === Stage.EDITING)!.tasks[0]).toMatchObject({
      id: 'task-1',
      version: 4,
    });
    expect(next.history).toEqual({ canUndo: true, canRedo: true });
  });
});
