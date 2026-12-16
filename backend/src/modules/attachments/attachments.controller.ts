import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import type {} from 'multer';

import { AttachmentDto, ProjectAction, ResumableUploadSessionDto } from '@hlopushka/shared';

import { ErrorCodes } from '@/core/exceptions';

import { AuthenticatedUser, CurrentUser } from '@/common/decorators/current-user.decorator';
import { ProjectAccess } from '@/common/decorators/project-access.decorator';
import { UuidPipe } from '@/common/pipes/uuid.pipe';

import { AttachmentsService } from './attachments.service';
import { AttachmentsQueryDto } from './dto/attachments-query.dto';
import { CompleteResumableUploadRequestDto } from './dto/complete-resumable-upload.dto';
import { CreateLinkAttachmentDto } from './dto/create-link-attachment.dto';
import { DeleteFolderAttachmentsQueryDto } from './dto/delete-folder-attachments.dto';
import { InitResumableUploadRequestDto } from './dto/init-resumable-upload.dto';
import { UploadAttachmentDto } from './dto/upload-attachment.dto';

const PROJECT_ID = new UuidPipe('Проект не найден', ErrorCodes.PROJECT_NOT_FOUND);
const ATTACHMENT_ID = new UuidPipe('Вложение не найдено', ErrorCodes.ATTACHMENT_NOT_FOUND);
const UPLOAD_SESSION_ID = new UuidPipe(
  'Сессия загрузки не найдена',
  ErrorCodes.UPLOAD_SESSION_NOT_FOUND,
);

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
  @Throttle({
    default: { ttl: 60_000, limit: () => (process.env.NODE_ENV === 'test' ? 500 : 30) },
  })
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

  @Post('upload-sessions')
  @ProjectAccess(ProjectAction.VIEW)
  @Throttle({
    default: { ttl: 60_000, limit: () => (process.env.NODE_ENV === 'test' ? 500 : 60) },
  })
  @HttpCode(HttpStatus.CREATED)
  public async initResumableUpload(
    @Param('id', PROJECT_ID) projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: InitResumableUploadRequestDto,
    @Headers('origin') origin: string | undefined,
  ): Promise<ResumableUploadSessionDto> {
    return this.attachments.initResumableUpload(projectId, user.id, dto, origin);
  }

  @Post('upload-sessions/:sessionId/complete')
  @ProjectAccess(ProjectAction.VIEW)
  @HttpCode(HttpStatus.CREATED)
  public async completeResumableUpload(
    @Param('id', PROJECT_ID) projectId: string,
    @Param('sessionId', UPLOAD_SESSION_ID) sessionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CompleteResumableUploadRequestDto,
  ): Promise<AttachmentDto> {
    return this.attachments.completeResumableUpload(projectId, user.id, sessionId, dto);
  }

  @Delete('upload-sessions/:sessionId')
  @ProjectAccess(ProjectAction.VIEW)
  @HttpCode(HttpStatus.NO_CONTENT)
  public async abortResumableUpload(
    @Param('id', PROJECT_ID) projectId: string,
    @Param('sessionId') sessionId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    await this.attachments.abortResumableUpload(projectId, user.id, sessionId);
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

  @Delete('folder')
  @ProjectAccess(ProjectAction.MANAGE)
  @HttpCode(HttpStatus.NO_CONTENT)
  public async removeFolder(
    @Param('id', PROJECT_ID) projectId: string,
    @Query() query: DeleteFolderAttachmentsQueryDto,
  ): Promise<void> {
    await this.attachments.removeFolder(projectId, query);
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
