import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';

import { BoardDto, ProjectAction } from '@hlopushka/shared';

import { ErrorCodes } from '@/core/exceptions';

import { AuthenticatedUser, CurrentUser } from '@/common/decorators/current-user.decorator';
import { ProjectAccess } from '@/common/decorators/project-access.decorator';
import { UuidPipe } from '@/common/pipes/uuid.pipe';
import { createValidationPipe } from '@/common/pipes/validation.pipe';

import { IMoveTaskInput, MoveTaskDto } from '@/modules/tasks/dto/move-task.dto';

import { BoardsService, ITaskMoveResult } from './boards.service';

const TASK_ID = new UuidPipe('Задача не найдена', ErrorCodes.TASK_NOT_FOUND);
const MOVE_TASK_BODY = createValidationPipe(ErrorCodes.TASK_VALIDATION, MoveTaskDto);

/** Маршруты чтения доски проекта и отмены/повтора перемещений. */
@Controller('projects/:id/board')
export class BoardsController {
  constructor(private readonly boards: BoardsService) {}

  @Get()
  @ProjectAccess(ProjectAction.VIEW)
  public getBoard(
    @Param('id') projectId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<BoardDto> {
    return this.boards.getBoard(projectId, user.id);
  }

  @Post('undo')
  @ProjectAccess(ProjectAction.MOVE_TASKS)
  @HttpCode(HttpStatus.OK)
  public undo(
    @Param('id') projectId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ITaskMoveResult> {
    return this.boards.undo(projectId, user.id);
  }

  @Post('redo')
  @ProjectAccess(ProjectAction.MOVE_TASKS)
  @HttpCode(HttpStatus.OK)
  public redo(
    @Param('id') projectId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ITaskMoveResult> {
    return this.boards.redo(projectId, user.id);
  }
}

/** Маршрут перемещения карточки через историю команд доски. */
@Controller('projects/:id/tasks')
export class TaskMoveController {
  constructor(private readonly boards: BoardsService) {}

  @Post(':taskId/move')
  @ProjectAccess(ProjectAction.MOVE_TASKS)
  @HttpCode(HttpStatus.OK)
  public move(
    @Param('id') projectId: string,
    @Param('taskId', TASK_ID) taskId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body(MOVE_TASK_BODY) dto: IMoveTaskInput,
  ): Promise<ITaskMoveResult> {
    return this.boards.moveTask(projectId, taskId, user.id, dto);
  }
}
