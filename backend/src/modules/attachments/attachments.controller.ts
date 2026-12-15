import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type {} from 'multer';

import { AttachmentDto, ProjectAction } from '@hlopushka/shared';

import { ErrorCodes } from '@/core/exceptions';

import { AuthenticatedUser, CurrentUser } from '@/common/decorators/current-user.decorator';
import { ProjectAccess } from '@/common/decorators/project-access.decorator';
import { UuidPipe } from '@/common/pipes/uuid.pipe';

import { AttachmentsService } from './attachments.service';
import { AttachmentsQueryDto } from './dto/attachments-query.dto';
import { CreateLinkAttachmentDto } from './dto/create-link-attachment.dto';
import { UploadAttachmentDto } from './dto/upload-attachment.dto';

const PROJECT_ID = new UuidPipe('Проект не найден', ErrorCodes.PROJECT_NOT_FOUND);
const ATTACHMENT_ID = new UuidPipe('Вложение не найдено', ErrorCodes.ATTACHMENT_NOT_FOUND);

/** HTTP-эндпоинты вложений проекта: просмотр, загрузка файлов, внешние ссылки и удаление. */
@Controller('projects/:id/attachments')
export class AttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  @Get()
  @ProjectAccess(ProjectAction.VIEW)
  public async list(
    @Param('id', PROJECT_ID) projectId: string,
    @Query() query: AttachmentsQueryDto,
  ): Promise<AttachmentDto[]> {
    return this.attachments.list(projectId, query);
  }

  @Post('upload')
  @ProjectAccess(ProjectAction.VIEW)
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(FileInterceptor('file'))
  public async upload(
    @Param('id', PROJECT_ID) projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: UploadAttachmentDto,
  ): Promise<AttachmentDto> {
    return this.attachments.uploadFile(projectId, user.id, file, dto);
  }

  @Post('link')
  @ProjectAccess(ProjectAction.VIEW)
  @HttpCode(HttpStatus.CREATED)
  public async createLink(
    @Param('id', PROJECT_ID) projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateLinkAttachmentDto,
  ): Promise<AttachmentDto> {
    return this.attachments.createExternalLink(projectId, user.id, dto);
  }

  @Delete(':attachmentId')
  @ProjectAccess(ProjectAction.MANAGE)
  @HttpCode(HttpStatus.NO_CONTENT)
  public async remove(
    @Param('id', PROJECT_ID) projectId: string,
    @Param('attachmentId', ATTACHMENT_ID) attachmentId: string,
  ): Promise<void> {
    await this.attachments.remove(projectId, attachmentId);
  }
}
