import { Priority, Stage, TaskDto, TaskType } from '@hlopushka/shared';

import { ConflictException, ErrorCodes, ValidationException } from '@/core/exceptions';
import {
  ITaskMover,
  MovedTaskSnapshot,
  MoveTaskParams,
  RestoreTaskPlacementParams,
} from '@/core/patterns/command';

import { ShootingTask } from '@/modules/tasks/entities/shooting-task.entity';
import { Task } from '@/modules/tasks/entities/task.entity';
import { TasksRepository } from '@/modules/tasks/tasks.repository';
import { TasksService } from '@/modules/tasks/tasks.service';

import {
  BoardsService,
  HISTORY_CLEANUP_INTERVAL_MS,
  HISTORY_TTL_MS,
  MAX_PROJECT_HISTORIES,
} from './boards.service';

const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const PROJECT_B = '22222222-2222-4222-8222-222222222222';
const USER_ANYA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_BORYA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TASK_1 = '33333333-3333-4333-8333-333333333333';
const TASK_2 = '44444444-4444-4444-8444-444444444444';
const AT = new Date('2026-11-20T10:00:00.000Z');

function makeTaskDto(id: string, stage: Stage, rank: string, version = 0): TaskDto {
  return {
    id,
    title: `Задача ${id}`,
    description: null,
    type: TaskType.SHOOTING,
    stage,
    priority: Priority.MEDIUM,
    rank,
    assignee: null,
    authorId: USER_ANYA,
    deadline: null,
    isOverdue: false,
    version,
    createdAt: AT.toISOString(),
    updatedAt: AT.toISOString(),
  };
}

function makeDomainTask(projectId: string, dto: TaskDto): Task {
  return new ShootingTask({
    id: dto.id,
    projectId,
    title: dto.title,
    description: dto.description,
    type: dto.type,
    stage: dto.stage,
    priority: dto.priority,
    rank: dto.rank,
    assigneeId: null,
    assignee: dto.assignee,
    authorId: dto.authorId,
    deadline: dto.deadline ? new Date(dto.deadline) : null,
    version: dto.version,
    createdAt: AT,
    updatedAt: AT,
  });
}

/** Хранилище задач в памяти для имитации `TasksRepository`. */
class FakeTasksRepository {
  public tasksByProject = new Map<string, Task[]>();

  public async findByProjectOrdered(projectId: string): Promise<Task[]> {
    return this.tasksByProject.get(projectId) ?? [];
  }
}

/** Исполнитель перемещений в памяти для имитации `TasksService` (`ITaskMover`). */
class FakeTaskMover implements ITaskMover {
  public readonly store = new Map<string, TaskDto>();
  private rankSeq = 1;

  public seed(task: TaskDto): void {
    this.store.set(task.id, task);
  }

  public async moveTask(params: MoveTaskParams): Promise<MovedTaskSnapshot> {
    const current = this.store.get(params.taskId);
    if (!current) throw new Error(`Task ${params.taskId} not seeded`);

    const before = { stage: current.stage, rank: current.rank };
    const versionBefore = current.version;
    const updated: TaskDto = {
      ...current,
      stage: params.toStage,
      rank: `r${this.rankSeq++}`,
      version: current.version + 1,
    };
    this.store.set(params.taskId, updated);
    return { task: updated, before, versionBefore };
  }

  public async restoreTaskPlacement(params: RestoreTaskPlacementParams): Promise<TaskDto> {
    const current = this.store.get(params.taskId);
    if (!current) throw new Error(`Task ${params.taskId} not seeded`);
    if (current.version !== params.expectedVersion) {
      throw new ConflictException(
        'Задача уже была изменена',
        { id: params.taskId, expectedVersion: params.expectedVersion, version: current.version },
        ErrorCodes.TASK_VERSION_CONFLICT,
      );
    }

    const updated: TaskDto = {
      ...current,
      stage: params.toStage,
      rank: params.rank,
      version: current.version + 1,
    };
    this.store.set(params.taskId, updated);
    return updated;
  }
}

describe('BoardsService (история команд, изоляция, TTL и dispose)', () => {
  let repo: FakeTasksRepository;
  let mover: FakeTaskMover;
  let service: BoardsService;

  beforeEach(() => {
    repo = new FakeTasksRepository();
    mover = new FakeTaskMover();
    mover.seed(makeTaskDto(TASK_1, Stage.TODO, 'a0', 0));
    mover.seed(makeTaskDto(TASK_2, Stage.IN_PROGRESS, 'a0', 0));
    service = new BoardsService(
      repo as unknown as TasksRepository,
      mover as unknown as TasksService,
    );
  });

  afterEach(() => {
    service.dispose();
    jest.useRealTimers();
  });

  describe('moveTask, historyState и getBoard', () => {
    it('записывает команду перемещения и отражает состояние истории в getBoard', async () => {
      const dto = mover.store.get(TASK_1)!;
      repo.tasksByProject.set(PROJECT_A, [makeDomainTask(PROJECT_A, dto)]);

      expect(service.historyState(USER_ANYA, PROJECT_A)).toEqual({
        canUndo: false,
        canRedo: false,
      });

      const moved = await service.moveTask(PROJECT_A, TASK_1, USER_ANYA, {
        expectedVersion: 0,
        toStage: Stage.IN_PROGRESS,
      });

      expect(moved.task.stage).toBe(Stage.IN_PROGRESS);
      expect(moved.task.version).toBe(1);
      expect(moved.history).toEqual({ canUndo: true, canRedo: false });
      expect(service.historyState(USER_ANYA, PROJECT_A)).toEqual({
        canUndo: true,
        canRedo: false,
      });

      const board = await service.getBoard(PROJECT_A, USER_ANYA);
      expect(board.history).toEqual({ canUndo: true, canRedo: false });
    });

    it('нормализует регистр UUID при поиске истории', async () => {
      await service.moveTask(PROJECT_A.toUpperCase(), TASK_1, USER_ANYA.toUpperCase(), {
        expectedVersion: 0,
        toStage: Stage.IN_PROGRESS,
      });

      expect(service.historyState(USER_ANYA.toLowerCase(), PROJECT_A.toLowerCase())).toEqual({
        canUndo: true,
        canRedo: false,
      });
    });
  });

  describe('изоляция историй пользователей и проектов', () => {
    it('разные пользователи имеют независимые истории в одном проекте', async () => {
      await service.moveTask(PROJECT_A, TASK_1, USER_ANYA, {
        expectedVersion: 0,
        toStage: Stage.IN_PROGRESS,
      });

      expect(service.historyState(USER_ANYA, PROJECT_A)).toEqual({
        canUndo: true,
        canRedo: false,
      });
      expect(service.historyState(USER_BORYA, PROJECT_A)).toEqual({
        canUndo: false,
        canRedo: false,
      });

      const boryaBoard = await service.getBoard(PROJECT_A, USER_BORYA);
      expect(boryaBoard.history).toEqual({ canUndo: false, canRedo: false });

      await expect(service.undo(PROJECT_A, USER_BORYA)).rejects.toMatchObject({
        code: ErrorCodes.NOTHING_TO_UNDO,
      });
    });

    it('истории одного пользователя в разных проектах не смешиваются', async () => {
      await service.moveTask(PROJECT_A, TASK_1, USER_ANYA, {
        expectedVersion: 0,
        toStage: Stage.IN_PROGRESS,
      });

      expect(service.historyState(USER_ANYA, PROJECT_A)).toEqual({
        canUndo: true,
        canRedo: false,
      });
      expect(service.historyState(USER_ANYA, PROJECT_B)).toEqual({
        canUndo: false,
        canRedo: false,
      });
    });
  });

  describe('undo и redo', () => {
    it('выполняет отмену и повтор, восстанавливая этап, ранг и состояние истории', async () => {
      const moved = await service.moveTask(PROJECT_A, TASK_1, USER_ANYA, {
        expectedVersion: 0,
        toStage: Stage.IN_PROGRESS,
      });
      const movedRank = moved.task.rank;

      const undone = await service.undo(PROJECT_A, USER_ANYA);
      expect(undone.task.stage).toBe(Stage.TODO);
      expect(undone.task.rank).toBe('a0');
      expect(undone.task.version).toBe(2);
      expect(undone.history).toEqual({ canUndo: false, canRedo: true });

      const redone = await service.redo(PROJECT_A, USER_ANYA);
      expect(redone.task.stage).toBe(Stage.IN_PROGRESS);
      expect(redone.task.rank).toBe(movedRank);
      expect(redone.task.version).toBe(3);
      expect(redone.history).toEqual({ canUndo: true, canRedo: false });
    });

    it('выбрасывает NOTHING_TO_UNDO и NOTHING_TO_REDO на пустой истории', async () => {
      const undoCall = service.undo(PROJECT_A, USER_ANYA);
      await expect(undoCall).rejects.toBeInstanceOf(ValidationException);
      await expect(undoCall).rejects.toMatchObject({ code: ErrorCodes.NOTHING_TO_UNDO });

      const redoCall = service.redo(PROJECT_A, USER_ANYA);
      await expect(redoCall).rejects.toBeInstanceOf(ValidationException);
      await expect(redoCall).rejects.toMatchObject({ code: ErrorCodes.NOTHING_TO_REDO });
    });

    it('выбрасывает NOTHING_TO_UNDO после исчерпания стека и NOTHING_TO_REDO без отмен', async () => {
      await service.moveTask(PROJECT_A, TASK_1, USER_ANYA, {
        expectedVersion: 0,
        toStage: Stage.IN_PROGRESS,
      });

      await expect(service.redo(PROJECT_A, USER_ANYA)).rejects.toMatchObject({
        code: ErrorCodes.NOTHING_TO_REDO,
      });

      await service.undo(PROJECT_A, USER_ANYA);

      await expect(service.undo(PROJECT_A, USER_ANYA)).rejects.toMatchObject({
        code: ErrorCodes.NOTHING_TO_UNDO,
      });
    });

    it('сериализует два одновременных undo по одному ключу без повреждения истории', async () => {
      await service.moveTask(PROJECT_A, TASK_1, USER_ANYA, {
        expectedVersion: 0,
        toStage: Stage.IN_PROGRESS,
      });
      await service.moveTask(PROJECT_A, TASK_2, USER_ANYA, {
        expectedVersion: 0,
        toStage: Stage.DONE,
      });

      let inFlight = 0;
      let maxConcurrent = 0;
      const originalRestore = mover.restoreTaskPlacement.bind(mover);
      jest.spyOn(mover, 'restoreTaskPlacement').mockImplementation(async (params) => {
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 15));
        try {
          return await originalRestore(params);
        } finally {
          inFlight -= 1;
        }
      });

      const [firstUndo, secondUndo] = await Promise.all([
        service.undo(PROJECT_A, USER_ANYA),
        service.undo(PROJECT_A, USER_ANYA),
      ]);

      expect(maxConcurrent).toBe(1);
      expect(firstUndo.task.id).toBe(TASK_2);
      expect(firstUndo.task.stage).toBe(Stage.IN_PROGRESS);
      expect(firstUndo.history).toEqual({ canUndo: true, canRedo: true });

      expect(secondUndo.task.id).toBe(TASK_1);
      expect(secondUndo.task.stage).toBe(Stage.TODO);
      expect(secondUndo.history).toEqual({ canUndo: false, canRedo: true });
    });

    it('не оставляет пустую запись в histories, если первый moveTask завершился ошибкой', async () => {
      jest
        .spyOn(mover, 'moveTask')
        .mockRejectedValueOnce(new ValidationException('Ошибка', null, ErrorCodes.VALIDATION));

      await expect(
        service.moveTask(PROJECT_A, TASK_1, USER_ANYA, {
          expectedVersion: 0,
          toStage: Stage.IN_PROGRESS,
        }),
      ).rejects.toThrow(ValidationException);

      const internals = service as unknown as { histories: Map<string, unknown> };
      expect(internals.histories.size).toBe(0);
      expect(service.historyState(USER_ANYA, PROJECT_A)).toEqual({
        canUndo: false,
        canRedo: false,
      });
    });
  });

  describe('evictExpired и TTL (2 часа)', () => {
    it('удаляет неактивные ≥ 2 часов истории и сохраняет активные', async () => {
      const nowSpy = jest.spyOn(Date, 'now');
      const baseTime = 1_700_000_000_000;

      nowSpy.mockReturnValue(baseTime);
      await service.moveTask(PROJECT_A, TASK_1, USER_ANYA, {
        expectedVersion: 0,
        toStage: Stage.IN_PROGRESS,
      });

      // Боря активен спустя час после Ани.
      nowSpy.mockReturnValue(baseTime + HISTORY_TTL_MS / 2);
      await service.moveTask(PROJECT_A, TASK_2, USER_BORYA, {
        expectedVersion: 0,
        toStage: Stage.DONE,
      });

      // Прошло ровно 2 часа с активности Ани (и 1 час с активности Бори).
      const checkAt = baseTime + HISTORY_TTL_MS;
      nowSpy.mockReturnValue(checkAt);
      service.evictExpired(checkAt);

      expect(service.historyState(USER_ANYA, PROJECT_A)).toEqual({
        canUndo: false,
        canRedo: false,
      });
      expect(service.historyState(USER_BORYA, PROJECT_A)).toEqual({
        canUndo: true,
        canRedo: false,
      });

      nowSpy.mockRestore();
    });

    it('отложенно вытесняет протухшую историю при обращении к undo', async () => {
      const nowSpy = jest.spyOn(Date, 'now');
      const baseTime = 1_700_000_000_000;

      nowSpy.mockReturnValue(baseTime);
      await service.moveTask(PROJECT_A, TASK_1, USER_ANYA, {
        expectedVersion: 0,
        toStage: Stage.IN_PROGRESS,
      });

      nowSpy.mockReturnValue(baseTime + HISTORY_TTL_MS);
      await expect(service.undo(PROJECT_A, USER_ANYA)).rejects.toMatchObject({
        code: ErrorCodes.NOTHING_TO_UNDO,
      });

      nowSpy.mockRestore();
    });

    it('ограничивает размер histories по LRU (MAX_PROJECT_HISTORIES) и вытесняет наименее используемую запись', async () => {
      const userIdFor = (index: number): string =>
        `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

      for (let i = 0; i < MAX_PROJECT_HISTORIES; i += 1) {
        const taskId = `task-${i}`;
        mover.seed(makeTaskDto(taskId, Stage.TODO, 'a0', 0));
        await service.moveTask(PROJECT_A, taskId, userIdFor(i), {
          expectedVersion: 0,
          toStage: Stage.IN_PROGRESS,
        });
      }

      // Освежаем запись 0 через undo → теперь самой старой (LRU) становится запись 1.
      await service.undo(PROJECT_A, userIdFor(0));

      const overflowTaskId = 'task-overflow';
      mover.seed(makeTaskDto(overflowTaskId, Stage.TODO, 'a0', 0));
      await service.moveTask(PROJECT_A, overflowTaskId, userIdFor(MAX_PROJECT_HISTORIES), {
        expectedVersion: 0,
        toStage: Stage.IN_PROGRESS,
      });

      const internals = service as unknown as { histories: Map<string, unknown> };
      expect(internals.histories.size).toBe(MAX_PROJECT_HISTORIES);
      // Запись 0 сохранена (т.к. была недавно использована), запись 1 вытеснена.
      expect(service.historyState(userIdFor(0), PROJECT_A)).toEqual({
        canUndo: false,
        canRedo: true,
      });
      expect(service.historyState(userIdFor(1), PROJECT_A)).toEqual({
        canUndo: false,
        canRedo: false,
      });
      expect(service.historyState(userIdFor(MAX_PROJECT_HISTORIES), PROJECT_A)).toEqual({
        canUndo: true,
        canRedo: false,
      });
    });
  });

  describe('dispose и onModuleDestroy', () => {
    it('останавливает таймер очистки и освобождает накопленные истории', async () => {
      jest.useFakeTimers();
      const clearIntervalSpy = jest.spyOn(global, 'clearInterval');
      const localService = new BoardsService(
        repo as unknown as TasksRepository,
        mover as unknown as TasksService,
      );

      await localService.moveTask(PROJECT_A, TASK_1, USER_ANYA, {
        expectedVersion: 0,
        toStage: Stage.IN_PROGRESS,
      });
      expect(localService.historyState(USER_ANYA, PROJECT_A)).toEqual({
        canUndo: true,
        canRedo: false,
      });

      const evictSpy = jest.spyOn(localService, 'evictExpired');
      localService.dispose();

      expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
      expect(localService.historyState(USER_ANYA, PROJECT_A)).toEqual({
        canUndo: false,
        canRedo: false,
      });

      // После dispose фоновый интервал больше не вызывает evictExpired.
      jest.advanceTimersByTime(HISTORY_CLEANUP_INTERVAL_MS * 3);
      expect(evictSpy).not.toHaveBeenCalled();

      // Повторный вызов onModuleDestroy безопасен и не вызывает clearInterval повторно.
      localService.onModuleDestroy();
      expect(clearIntervalSpy).toHaveBeenCalledTimes(1);

      clearIntervalSpy.mockRestore();
    });
  });
});
