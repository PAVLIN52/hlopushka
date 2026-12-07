import { Injectable, OnModuleInit } from '@nestjs/common';

import {
  BoardEvent,
  BoardHistoryDto,
  CreateTaskDto,
  Stage,
  TaskDto,
  TaskType,
  UpdateTaskDto,
} from '@hlopushka/shared';

import { ConflictException, ErrorCodes } from '@/core/exceptions';
import {
  ITaskMover,
  MovedTaskSnapshot,
  MoveTaskParams,
  RestoreTaskPlacementParams,
} from '@/core/patterns/command';
import { TaskCreatorRegistry } from '@/core/patterns/factory';
import { BoardEventBus } from '@/core/patterns/observer';
import { TaskStageContext } from '@/core/patterns/state';

import { ProjectsService } from '@/modules/projects/projects.service';

import { IMoveTaskInput } from './dto/move-task.dto';
import { ColorTaskCreator } from './entities/color-task.creator';
import { EditingTaskCreator } from './entities/editing-task.creator';
import { GraphicsTaskCreator } from './entities/graphics-task.creator';
import { OtherTaskCreator } from './entities/other-task.creator';
import { ShootingTaskCreator } from './entities/shooting-task.creator';
import { SoundTaskCreator } from './entities/sound-task.creator';
import { ITaskData, Task } from './entities/task.entity';
import { IMovedTaskRecord, TasksRepository } from './tasks.repository';

const DEADLINE_AFTER_PROJECT_DUE = 'DEADLINE_AFTER_PROJECT_DUE';

export interface ITaskWriteResult {
  task: TaskDto;
  warnings: (typeof DEADLINE_AFTER_PROJECT_DUE)[];
}

export interface ITaskMoveResult {
  task: TaskDto;
  history: BoardHistoryDto;
}

/** Создание, редактирование, перемещение и удаление карточек проекта. */
@Injectable()
export class TasksService implements OnModuleInit, ITaskMover {
  constructor(
    private readonly tasks: TasksRepository,
    private readonly projects: ProjectsService,
    private readonly creators: TaskCreatorRegistry<Task, ITaskData>,
    private readonly events: BoardEventBus,
  ) {}

  public async create(
    projectId: string,
    authorId: string,
    dto: CreateTaskDto,
  ): Promise<ITaskWriteResult> {
    const { dueDate } = await this.projects.getById(projectId);
    const stage = this.creators.get(dto.type).resolveStage(dto.stage);
    const task = await this.tasks.create({
      ...dto,
      projectId,
      authorId,
      stage,
      deadline: dto.deadline === undefined ? undefined : new Date(dto.deadline),
    });
    const result = this.toWriteResult(task, dueDate);
    await this.publish('task.created', task.data.projectId, authorId, result.task);
    return result;
  }

  public async update(
    projectId: string,
    taskId: string,
    actorId: string,
    dto: UpdateTaskDto,
  ): Promise<ITaskWriteResult> {
    const { dueDate } = await this.projects.getById(projectId);
    const { deadline, ...changes } = dto;
    const task = await this.tasks.updateWithVersion(taskId, {
      ...changes,
      projectId,
      deadline: typeof deadline === 'string' ? new Date(deadline) : deadline,
    });
    const result = this.toWriteResult(task, dueDate);
    await this.publish('task.updated', task.data.projectId, actorId, result.task);
    return result;
  }

  public async move(
    projectId: string,
    taskId: string,
    actorId: string,
    dto: IMoveTaskInput,
  ): Promise<ITaskMoveResult> {
    const { task } = await this.moveTask({ projectId, taskId, actorId, ...dto });
    return { task, history: { canUndo: false, canRedo: false } };
  }

  /** Перемещает задачу в другой этап или позицию и возвращает снимок для команды отмены. */
  public async moveTask(params: MoveTaskParams): Promise<MovedTaskSnapshot> {
    const { projectId, taskId, actorId, expectedVersion, toStage, beforeId, afterId } = params;
    const validate = (from: Stage): void => new TaskStageContext(from).transitionTo(toStage);
    const attempt = (version: number): Promise<IMovedTaskRecord> =>
      this.tasks.moveWithSnapshot(
        taskId,
        { projectId, expectedVersion: version, toStage, beforeId, afterId },
        validate,
      );

    let moved: IMovedTaskRecord;
    try {
      moved = await attempt(expectedVersion);
    } catch (error) {
      if (!(error instanceof ConflictException) || error.code !== ErrorCodes.TASK_VERSION_CONFLICT)
        throw error;
      const current = await this.tasks.findInProject(projectId, taskId);
      moved = await attempt(current.data.version);
    }

    const dto = moved.task.toDto(new Date());
    await this.publishMoved(moved.task.data.projectId, actorId, dto);
    return { task: dto, before: moved.before, versionBefore: moved.versionBefore };
  }

  /** Восстанавливает этап и позицию задачи при отмене или повторе без повтора при конфликте. */
  public async restoreTaskPlacement(params: RestoreTaskPlacementParams): Promise<TaskDto> {
    const { projectId, taskId, actorId, expectedVersion, toStage, rank } = params;
    const validate = (from: Stage): void => new TaskStageContext(from).transitionTo(toStage);
    const task = await this.tasks.restoreWithVersion(
      taskId,
      { projectId, expectedVersion, toStage, rank },
      validate,
    );
    const dto = task.toDto(new Date());
    await this.publishMoved(task.data.projectId, actorId, dto);
    return dto;
  }

  public async delete(projectId: string, taskId: string, actorId: string): Promise<void> {
    await this.tasks.deleteInProject(projectId, taskId);
    await this.publish('task.deleted', projectId.toLowerCase(), actorId, {
      taskId: taskId.toLowerCase(),
    });
  }

  private publishMoved(projectId: string, actorId: string, dto: TaskDto): Promise<void> {
    return this.publish('task.moved', projectId, actorId, {
      taskId: dto.id,
      stage: dto.stage,
      rank: dto.rank,
      version: dto.version,
    });
  }

  private publish(
    type: BoardEvent['type'],
    projectId: string,
    actorId: string,
    payload: unknown,
  ): Promise<void> {
    return this.events.notify({
      type,
      projectId,
      actorId,
      occurredAt: new Date().toISOString(),
      payload,
    });
  }

  private toWriteResult(task: Task, projectDue: Date | null): ITaskWriteResult {
    const dto = task.toDto(new Date());
    const afterProjectDue =
      dto.deadline &&
      projectDue &&
      dto.deadline.slice(0, 10) > projectDue.toISOString().slice(0, 10);
    return { task: dto, warnings: afterProjectDue ? [DEADLINE_AFTER_PROJECT_DUE] : [] };
  }

  public onModuleInit(): void {
    this.creators.register(TaskType.SHOOTING, new ShootingTaskCreator());
    this.creators.register(TaskType.EDITING, new EditingTaskCreator());
    this.creators.register(TaskType.COLOR, new ColorTaskCreator());
    this.creators.register(TaskType.SOUND, new SoundTaskCreator());
    this.creators.register(TaskType.GRAPHICS, new GraphicsTaskCreator());
    this.creators.register(TaskType.OTHER, new OtherTaskCreator());
  }
}
