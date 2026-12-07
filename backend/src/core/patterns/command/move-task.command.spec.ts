import { Priority, Stage, type TaskDto, TaskType } from '@hlopushka/shared';

import { ConflictException, ErrorCodes, ValidationException } from '@/core/exceptions';

import {
  CommandHistory,
  type ITaskMover,
  MoveTaskCommand,
  type MovedTaskSnapshot,
  type MoveTaskParams,
  type RestoreTaskPlacementParams,
} from './index';

class InMemoryTaskMover implements ITaskMover {
  public readonly moveCalls: MoveTaskParams[] = [];
  public readonly restoreCalls: RestoreTaskPlacementParams[] = [];
  private readonly tasks = new Map<string, TaskDto>();
  private rankSeq = 0;

  constructor(initialTasks: readonly TaskDto[]) {
    for (const task of initialTasks) {
      this.tasks.set(task.id, { ...task });
    }
  }

  public get(taskId: string): TaskDto {
    const task = this.tasks.get(taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found in test mover`);
    }
    return { ...task };
  }

  public externalUpdate(taskId: string, patch: Partial<Pick<TaskDto, 'stage' | 'rank' | 'title'>>): TaskDto {
    const current = this.get(taskId);
    const updated: TaskDto = {
      ...current,
      ...patch,
      version: current.version + 1,
      updatedAt: new Date().toISOString(),
    };
    this.tasks.set(taskId, updated);
    return { ...updated };
  }

  public moveTask(params: MoveTaskParams): Promise<MovedTaskSnapshot> {
    this.moveCalls.push(params);
    const current = this.get(params.taskId);
    if (current.version !== params.expectedVersion) {
      return Promise.reject(
        new ConflictException(
          'Версия задачи устарела',
          { expected: params.expectedVersion, actual: current.version },
          ErrorCodes.TASK_VERSION_CONFLICT,
        ),
      );
    }

    const before = { stage: current.stage, rank: current.rank };
    const versionBefore = current.version;
    this.rankSeq += 1;
    const updated: TaskDto = {
      ...current,
      stage: params.toStage,
      rank: `r${String(this.rankSeq).padStart(3, '0')}`,
      version: current.version + 1,
      updatedAt: new Date().toISOString(),
    };
    this.tasks.set(params.taskId, updated);

    return Promise.resolve({
      task: { ...updated },
      before,
      versionBefore,
    });
  }

  public restoreTaskPlacement(params: RestoreTaskPlacementParams): Promise<TaskDto> {
    this.restoreCalls.push(params);
    const current = this.get(params.taskId);
    if (current.version !== params.expectedVersion) {
      return Promise.reject(
        new ConflictException(
          'Версия задачи устарела',
          { expected: params.expectedVersion, actual: current.version },
          ErrorCodes.TASK_VERSION_CONFLICT,
        ),
      );
    }

    const updated: TaskDto = {
      ...current,
      stage: params.toStage,
      rank: params.rank,
      version: current.version + 1,
      updatedAt: new Date().toISOString(),
    };
    this.tasks.set(params.taskId, updated);
    return Promise.resolve({ ...updated });
  }
}

function createTask(overrides: Partial<TaskDto> = {}): TaskDto {
  const now = '2026-12-07T12:00:00.000Z';
  return {
    id: 'task-1',
    title: 'Смонтировать тизер',
    description: null,
    type: TaskType.EDITING,
    stage: Stage.PREPRODUCTION,
    priority: Priority.MEDIUM,
    rank: 'a0',
    assignee: null,
    authorId: 'user-1',
    deadline: null,
    isOverdue: false,
    version: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('MoveTaskCommand', () => {
  it('перемещает задачу через execute() и возвращает исходные stage/rank в undo() с версией после переноса', async () => {
    const initial = createTask({ stage: Stage.PREPRODUCTION, rank: 'a0', version: 1 });
    const mover = new InMemoryTaskMover([initial]);
    const command = new MoveTaskCommand(mover, {
      projectId: 'proj-1',
      taskId: initial.id,
      actorId: 'user-1',
      expectedVersion: 1,
      toStage: Stage.SHOOTING,
    });

    const moved = await command.execute();
    expect(moved.stage).toBe(Stage.SHOOTING);
    expect(moved.rank).toBe('r001');
    expect(moved.version).toBe(2);

    const undone = await command.undo();
    expect(undone.stage).toBe(Stage.PREPRODUCTION);
    expect(undone.rank).toBe('a0');
    expect(undone.version).toBe(3);
    expect(mover.restoreCalls[0]).toEqual({
      projectId: 'proj-1',
      taskId: initial.id,
      actorId: 'user-1',
      expectedVersion: 2,
      toStage: Stage.PREPRODUCTION,
      rank: 'a0',
    });
  });

  it('бросает NOTHING_TO_UNDO, если вызвать undo() до execute()', async () => {
    const initial = createTask();
    const mover = new InMemoryTaskMover([initial]);
    const command = new MoveTaskCommand(mover, {
      projectId: 'proj-1',
      taskId: initial.id,
      actorId: 'user-1',
      expectedVersion: 1,
      toStage: Stage.SHOOTING,
    });

    await expect(command.undo()).rejects.toThrow(ValidationException);
    await expect(command.undo()).rejects.toMatchObject({
      code: ErrorCodes.NOTHING_TO_UNDO,
    });
  });

  it('бросает ConflictException (TASK_VERSION_CONFLICT), если задача изменена извне перед undo()', async () => {
    const initial = createTask({ stage: Stage.PREPRODUCTION, rank: 'a0', version: 1 });
    const mover = new InMemoryTaskMover([initial]);
    const command = new MoveTaskCommand(mover, {
      projectId: 'proj-1',
      taskId: initial.id,
      actorId: 'user-1',
      expectedVersion: 1,
      toStage: Stage.EDITING,
    });

    await command.execute();
    mover.externalUpdate(initial.id, { title: 'Изменено другим участником' });

    await expect(command.undo()).rejects.toThrow(ConflictException);
    await expect(command.undo()).rejects.toMatchObject({
      code: ErrorCodes.TASK_VERSION_CONFLICT,
    });
  });

  it('SC-006: 10 перемещений одной задачи → 10 undo возвращают исходные stage/rank, 10 redo — конечные', async () => {
    const initial = createTask({ stage: Stage.PREPRODUCTION, rank: 'a0', version: 1 });
    const mover = new InMemoryTaskMover([initial]);
    const history = new CommandHistory<TaskDto>();

    const stages: Stage[] = [
      Stage.SHOOTING,
      Stage.EDITING,
      Stage.COLOR,
      Stage.SOUND,
      Stage.DELIVERY,
      Stage.COLOR,
      Stage.EDITING,
      Stage.SHOOTING,
      Stage.SOUND,
      Stage.DELIVERY,
    ];

    let lastTask = initial;
    for (const toStage of stages) {
      const cmd = new MoveTaskCommand(mover, {
        projectId: 'proj-1',
        taskId: initial.id,
        actorId: 'user-1',
        expectedVersion: lastTask.version,
        toStage,
      });
      lastTask = await history.execute(cmd);
    }

    const finalStage = lastTask.stage;
    const finalRank = lastTask.rank;
    expect(finalStage).toBe(Stage.DELIVERY);
    expect(finalRank).toBe('r010');
    expect(history.size).toBe(10);

    for (let i = 0; i < stages.length; i += 1) {
      await history.undo();
    }

    const afterUndos = mover.get(initial.id);
    expect(afterUndos.stage).toBe(initial.stage);
    expect(afterUndos.rank).toBe(initial.rank);
    expect(history.state()).toEqual({ canUndo: false, canRedo: true });

    for (let i = 0; i < stages.length; i += 1) {
      await history.redo();
    }

    const afterRedos = mover.get(initial.id);
    expect(afterRedos.stage).toBe(finalStage);
    expect(afterRedos.rank).toBe(finalRank);
    expect(history.state()).toEqual({ canUndo: true, canRedo: false });
  });

  it('обновляет сохранённые before/after ранги, если restoreTaskPlacement скорректировал ранг из-за коллизии', async () => {
    const initial = createTask({ stage: Stage.PREPRODUCTION, rank: 'a0', version: 1 });
    const restoreCalls: RestoreTaskPlacementParams[] = [];
    let current: TaskDto = { ...initial };

    const adjustingMover: ITaskMover = {
      moveTask(params) {
        const before = { stage: current.stage, rank: current.rank };
        const versionBefore = current.version;
        current = { ...current, stage: params.toStage, rank: 'a1', version: current.version + 1 };
        return Promise.resolve({ task: { ...current }, before, versionBefore });
      },
      restoreTaskPlacement(params) {
        restoreCalls.push(params);
        const adjustedRank = params.rank === 'a0' ? 'Zz' : params.rank === 'a1' ? 'a2' : params.rank;
        current = { ...current, stage: params.toStage, rank: adjustedRank, version: current.version + 1 };
        return Promise.resolve({ ...current });
      },
    };

    const command = new MoveTaskCommand(adjustingMover, {
      projectId: 'proj-1',
      taskId: initial.id,
      actorId: 'user-1',
      expectedVersion: 1,
      toStage: Stage.SHOOTING,
    });

    await command.execute();
    const undone = await command.undo();
    expect(undone.rank).toBe('Zz');

    const redone = await command.execute();
    expect(redone.rank).toBe('a2');

    const undoneAgain = await command.undo();
    expect(undoneAgain.rank).toBe('Zz');
    expect(restoreCalls[2]?.rank).toBe('Zz');

    await command.execute();
    expect(restoreCalls[3]?.rank).toBe('a2');
  });
});
