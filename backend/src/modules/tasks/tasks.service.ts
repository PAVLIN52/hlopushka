import { Injectable, OnModuleInit } from '@nestjs/common';

import { CreateTaskDto, TaskDto, TaskType, UpdateTaskDto } from '@hlopushka/shared';

import { TaskCreatorRegistry } from '@/core/patterns/factory';

import { ProjectsService } from '@/modules/projects/projects.service';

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

/** Создание, редактирование и удаление карточек проекта. */
@Injectable()
export class TasksService implements OnModuleInit {
  constructor(
    private readonly tasks: TasksRepository,
    private readonly projects: ProjectsService,
    private readonly creators: TaskCreatorRegistry<Task, ITaskData>,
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
    return this.toWriteResult(task, dueDate);
  }

  public async update(
    projectId: string,
    taskId: string,
    dto: UpdateTaskDto,
  ): Promise<ITaskWriteResult> {
    const { dueDate } = await this.projects.getById(projectId);
    const { deadline, ...changes } = dto;
    const task = await this.tasks.updateWithVersion(taskId, {
      ...changes,
      projectId,
      deadline: typeof deadline === 'string' ? new Date(deadline) : deadline,
    });
    return this.toWriteResult(task, dueDate);
  }

  public delete(projectId: string, taskId: string): Promise<void> {
    return this.tasks.deleteInProject(projectId, taskId);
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
