import { Body, Controller, Delete, HttpCode, HttpStatus, Param, Patch, Post } from '@nestjs/common';

import {
  CreateTaskDto as CreateTaskContract,
  ProjectAction,
  UpdateTaskDto as UpdateTaskContract,
} from '@hlopushka/shared';

import { ErrorCodes } from '@/core/exceptions';

import { AuthenticatedUser, CurrentUser } from '@/common/decorators/current-user.decorator';
import { ProjectAccess } from '@/common/decorators/project-access.decorator';
import { UuidPipe } from '@/common/pipes/uuid.pipe';
import { createValidationPipe } from '@/common/pipes/validation.pipe';

import { CreateTaskDto } from './dto/create-task.dto';
import { IMoveTaskInput, MoveTaskDto } from './dto/move-task.dto';
import { UpdateTaskDto } from './dto/update-task.dto';
import { ITaskMoveResult, ITaskWriteResult, TasksService } from './tasks.service';

const TASK_ID = new UuidPipe('Задача не найдена', ErrorCodes.TASK_NOT_FOUND);
const CREATE_TASK_BODY = createValidationPipe(ErrorCodes.TASK_VALIDATION, CreateTaskDto);
const MOVE_TASK_BODY = createValidationPipe(ErrorCodes.TASK_VALIDATION, MoveTaskDto);
const UPDATE_TASK_BODY = createValidationPipe(ErrorCodes.TASK_VALIDATION, UpdateTaskDto);

/** Маршруты управления карточками для руководителя студии. */
@Controller('projects/:id/tasks')
export class TasksController {
  constructor(private readonly tasks: TasksService) {}

  @Post()
  @ProjectAccess(ProjectAction.MANAGE_TASKS)
  public create(
    @Param('id') projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body(CREATE_TASK_BODY) dto: CreateTaskContract,
  ): Promise<ITaskWriteResult> {
    return this.tasks.create(projectId, user.id, dto);
  }

  @Patch(':taskId')
  @ProjectAccess(ProjectAction.MANAGE_TASKS)
  public update(
    @Param('id') projectId: string,
    @Param('taskId', TASK_ID) taskId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body(UPDATE_TASK_BODY) dto: UpdateTaskContract,
  ): Promise<ITaskWriteResult> {
    return this.tasks.update(projectId, taskId, user.id, dto);
  }

  @Post(':taskId/move')
  @ProjectAccess(ProjectAction.MOVE_TASKS)
  @HttpCode(HttpStatus.OK)
  public move(
    @Param('id') projectId: string,
    @Param('taskId', TASK_ID) taskId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body(MOVE_TASK_BODY) dto: IMoveTaskInput,
  ): Promise<ITaskMoveResult> {
    return this.tasks.move(projectId, taskId, user.id, dto);
  }

  @Delete(':taskId')
  @ProjectAccess(ProjectAction.MANAGE_TASKS)
  @HttpCode(HttpStatus.NO_CONTENT)
  public delete(
    @Param('id') projectId: string,
    @Param('taskId', TASK_ID) taskId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    return this.tasks.delete(projectId, taskId, user.id);
  }
}
