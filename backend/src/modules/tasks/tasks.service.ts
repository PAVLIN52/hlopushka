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
import { TasksRepository } from './tasks.repository';

const DEADLINE_AFTER_PROJECT_DUE = 'DEADLINE_AFTER_PROJECT_DUE';

export interface ITaskWriteResult {
  task: TaskDto;
  warnings: (typeof DEADLINE_AFTER_PROJECT_DUE)[];
}

export interface ITaskMoveResult {
  task: TaskDto;
  history: BoardHistoryDto;
}

/** Создание, редактирование и удаление карточек проекта. */
@Injectable()
export class TasksService implements OnModuleInit {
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
    const validate = (from: Stage): void => new TaskStageContext(from).transitionTo(dto.toStage);
    const attempt = (expectedVersion: number): Promise<Task> =>
      this.tasks.moveWithVersion(taskId, { ...dto, projectId, expectedVersion }, validate);

    let task: Task;
    try {
      task = await attempt(dto.expectedVersion);
    } catch (error) {
      if (!(error instanceof ConflictException) || error.code !== ErrorCodes.TASK_VERSION_CONFLICT)
        throw error;
      const current = await this.tasks.findInProject(projectId, taskId);
      task = await attempt(current.data.version);
    }

    const result = task.toDto(new Date());
    await this.publish('task.moved', task.data.projectId, actorId, {
      taskId: result.id,
      stage: result.stage,
      rank: result.rank,
      version: result.version,
    });
    return { task: result, history: { canUndo: false, canRedo: false } };
  }

  public async delete(projectId: string, taskId: string, actorId: string): Promise<void> {
    await this.tasks.deleteInProject(projectId, taskId);
    await this.publish('task.deleted', projectId.toLowerCase(), actorId, {
      taskId: taskId.toLowerCase(),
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
