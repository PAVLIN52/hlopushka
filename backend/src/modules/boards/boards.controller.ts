import { Controller, Get, Param } from '@nestjs/common';

import { BoardDto, ProjectAction } from '@hlopushka/shared';

import { ProjectAccess } from '@/common/decorators/project-access.decorator';

import { BoardsService } from './boards.service';

/** Маршрут чтения доски проекта. */
@Controller('projects/:id/board')
export class BoardsController {
  constructor(private readonly boards: BoardsService) {}

  @Get()
  @ProjectAccess(ProjectAction.VIEW)
  public getBoard(@Param('id') projectId: string): Promise<BoardDto> {
    return this.boards.getBoard(projectId);
  }
}
