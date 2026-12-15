import { describe, expect, it } from 'vitest';

import { Priority, Stage, TaskType, type BoardDto, type TaskDto } from '@hlopushka/shared';

import { applyBoardEvent } from './use-board-socket';
import { applyServerMove } from './use-move-task';

function makeTask(overrides: Partial<TaskDto> = {}): TaskDto {
  return {
    id: 'task-1',
    title: 'Съёмка сцены',
    description: null,
    type: TaskType.SHOOTING,
    stage: Stage.IN_PROGRESS,
    priority: Priority.MEDIUM,
    rank: 'a0',
    deadline: null,
    isOverdue: false,
    assignee: { id: 'user-1', name: 'Оператор' },
    authorId: 'user-head',
    version: 3,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeBoard(tasks: TaskDto[]): BoardDto {
  return {
    columns: [
      { stage: Stage.TODO, tasks: tasks.filter((t) => t.stage === Stage.TODO) },
      { stage: Stage.IN_PROGRESS, tasks: tasks.filter((t) => t.stage === Stage.IN_PROGRESS) },
      { stage: Stage.DONE, tasks: tasks.filter((t) => t.stage === Stage.DONE) },
      { stage: Stage.REVISIONS, tasks: tasks.filter((t) => t.stage === Stage.REVISIONS) },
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
      actorId: 'user-head',
      occurredAt: '2026-01-01T00:00:01.000Z',
      payload: { userId: 'user-1' },
    });

    const inProgress = next.columns.find((c) => c.stage === Stage.IN_PROGRESS)!.tasks;
    expect(inProgress.find((t) => t.id === 'task-1')).toMatchObject({ assignee: null, version: 4 });
    expect(inProgress.find((t) => t.id === 'task-2')).toMatchObject({
      assignee: { id: 'user-2', name: 'Б' },
      version: 5,
    });
  });
});

describe('applyBoardEvent (task.moved)', () => {
  it('сбрасывает isOverdue при переносе просроченной задачи в Stage.DONE', () => {
    const overdueTask = makeTask({
      id: 'task-1',
      stage: Stage.IN_PROGRESS,
      deadline: '2020-01-01T00:00:00.000Z',
      isOverdue: true,
      version: 3,
    });
    const board = { ...makeBoard([overdueTask]), overdue: ['task-1'] };

    const { board: next } = applyBoardEvent(board, {
      type: 'task.moved',
      projectId: 'proj-1',
      actorId: 'user-head',
      occurredAt: '2026-01-01T00:00:02.000Z',
      payload: { taskId: 'task-1', stage: Stage.DONE, rank: 'a0', version: 4 },
    });

    const doneTasks = next.columns.find((c) => c.stage === Stage.DONE)!.tasks;
    expect(doneTasks[0]).toMatchObject({ id: 'task-1', stage: Stage.DONE, isOverdue: false });
    expect(next.overdue).toEqual([]);
  });
});

describe('applyServerMove', () => {
  it('не перезаписывает history, если пришёл устаревший ответ с меньшей версией задачи', () => {
    const currentTask = makeTask({ id: 'task-1', stage: Stage.DONE, version: 6 });
    const board = makeBoard([currentTask]);

    const next = applyServerMove(board, {
      task: makeTask({ id: 'task-1', stage: Stage.IN_PROGRESS, version: 4 }),
      history: { canUndo: false, canRedo: true },
    });

    expect(next).toBe(board);
    expect(next.history).toEqual({ canUndo: true, canRedo: false });
  });

  it('применяет перемещение и обновляет history для актуальной версии', () => {
    const currentTask = makeTask({ id: 'task-1', stage: Stage.TODO, version: 3 });
    const board = makeBoard([currentTask]);

    const next = applyServerMove(board, {
      task: makeTask({ id: 'task-1', stage: Stage.IN_PROGRESS, version: 4 }),
      history: { canUndo: true, canRedo: true },
    });

    expect(next.columns.find((c) => c.stage === Stage.TODO)!.tasks).toHaveLength(0);
    expect(next.columns.find((c) => c.stage === Stage.IN_PROGRESS)!.tasks[0]).toMatchObject({
      id: 'task-1',
      version: 4,
    });
    expect(next.history).toEqual({ canUndo: true, canRedo: true });
  });
});
