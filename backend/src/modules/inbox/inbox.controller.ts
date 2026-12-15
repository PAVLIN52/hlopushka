import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import { ConvertInboxItemResultDto, InboxItemDto, ProjectAction } from '@hlopushka/shared';

import { ErrorCodes } from '@/core/exceptions';

import { AuthenticatedUser, CurrentUser } from '@/common/decorators/current-user.decorator';
import { ProjectAccess } from '@/common/decorators/project-access.decorator';
import { UuidPipe } from '@/common/pipes/uuid.pipe';

import { ConvertInboxItemDto } from './dto/convert-inbox-item.dto';
import { CreateInboxItemDto } from './dto/create-inbox-item.dto';
import { InboxQueryDto } from './dto/inbox-query.dto';
import { UpdateInboxItemDto } from './dto/update-inbox-item.dto';
import { InboxService } from './inbox.service';

const PROJECT_ID = new UuidPipe('Проект не найден', ErrorCodes.PROJECT_NOT_FOUND);
const INBOX_ITEM_ID = new UuidPipe('Материал не найден', ErrorCodes.INBOX_ITEM_NOT_FOUND);

/** HTTP-эндпоинты «Пачки» материалов проекта и конвертации материалов в задачи. */
@Controller('projects/:id/inbox')
export class InboxController {
  constructor(private readonly inbox: InboxService) {}

  @Get()
  @ProjectAccess(ProjectAction.VIEW)
  public list(
    @Param('id', PROJECT_ID) projectId: string,
    @Query() query: InboxQueryDto,
  ): Promise<InboxItemDto[]> {
    return this.inbox.list(projectId, query.status);
  }

  @Post()
  @ProjectAccess(ProjectAction.VIEW)
  @HttpCode(HttpStatus.CREATED)
  public create(
    @Param('id', PROJECT_ID) projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateInboxItemDto,
  ): Promise<InboxItemDto> {
    return this.inbox.create(projectId, user.id, dto);
  }

  @Patch(':itemId')
  @ProjectAccess(ProjectAction.MANAGE)
  public update(
    @Param('id', PROJECT_ID) projectId: string,
    @Param('itemId', INBOX_ITEM_ID) itemId: string,
    @Body() dto: UpdateInboxItemDto,
  ): Promise<InboxItemDto> {
    return this.inbox.update(projectId, itemId, dto);
  }

  @Delete(':itemId')
  @ProjectAccess(ProjectAction.MANAGE)
  @HttpCode(HttpStatus.NO_CONTENT)
  public remove(
    @Param('id', PROJECT_ID) projectId: string,
    @Param('itemId', INBOX_ITEM_ID) itemId: string,
  ): Promise<void> {
    return this.inbox.remove(projectId, itemId);
  }

  @Post(':itemId/convert-to-task')
  @ProjectAccess(ProjectAction.MANAGE)
  @HttpCode(HttpStatus.CREATED)
  public convertToTask(
    @Param('id', PROJECT_ID) projectId: string,
    @Param('itemId', INBOX_ITEM_ID) itemId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ConvertInboxItemDto,
  ): Promise<ConvertInboxItemResultDto> {
    return this.inbox.convertToTask(projectId, itemId, user.id, dto);
  }
}
