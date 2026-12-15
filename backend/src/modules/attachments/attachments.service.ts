import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import type {} from 'multer';

import { AttachmentDto, StorageProvider } from '@hlopushka/shared';

import { ErrorCodes, NotFoundException, ValidationException } from '@/core/exceptions';
import { AppLogger } from '@/core/patterns/singleton';

import { APP_CONFIG, AppConfig } from '@/config/app.config';

import { StorageService } from '@/modules/storage/storage.service';

import { AttachmentsRepository } from './attachments.repository';
import { AttachmentsQueryDto } from './dto/attachments-query.dto';
import { CreateLinkAttachmentDto } from './dto/create-link-attachment.dto';
import { UploadAttachmentDto } from './dto/upload-attachment.dto';

const DEFAULT_MIME_TYPE = 'application/octet-stream';
const EXTERNAL_LINK_MIME_TYPE = 'text/uri-list';
const DEFAULT_FILE_NAME = 'file';
const MAX_FILE_NAME_LENGTH = 255;
const MAX_MIME_TYPE_LENGTH = 150;
const MAX_EXTERNAL_URL_LENGTH = 1000;
const FOLDER_TASKS = 'Задачи';
const FOLDER_MATERIALS = 'Материалы';

/**
 * Аккуратно нормализует имя загруженного файла:
 * - восстанавливает UTF-8 из `latin1`, если Multer/Busboy декодировал кириллицу как ISO-8859-1;
 * - оставляет уже валидные UTF-8 имена нетронутыми;
 * - убирает управляющие символы и разделители пути и ограничивает длину до 255 символов.
 */
function normalizeUploadedFileName(rawName: string | undefined): string {
  const source = rawName ?? '';
  let decoded = source;

  let hasHighLatin1Byte = false;
  let allWithinLatin1 = true;
  for (let i = 0; i < source.length; i += 1) {
    const code = source.charCodeAt(i);
    if (code > 0xff) {
      allWithinLatin1 = false;
      break;
    }
    if (code >= 0x80) {
      hasHighLatin1Byte = true;
    }
  }

  if (allWithinLatin1 && hasHighLatin1Byte) {
    const candidate = Buffer.from(source, 'latin1').toString('utf8');
    if (!candidate.includes('\uFFFD')) {
      decoded = candidate;
    }
  }

  const sanitized = decoded
    .replace(/[\r\n\0]+/g, ' ')
    .replace(/^.*[/\\]/, '')
    .trim()
    .slice(0, MAX_FILE_NAME_LENGTH);

  return sanitized.length > 0 ? sanitized : DEFAULT_FILE_NAME;
}

/**
 * Бизнес-логика вложений проекта: список, загрузка файлов в облачное хранилище студии
 * с откатом при сбое БД, прикрепление внешних ссылок и безопасное удаление.
 */
@Injectable()
export class AttachmentsService {
  constructor(
    private readonly repo: AttachmentsRepository,
    private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Возвращает вложения проекта с опциональной фильтрацией по задаче или материалу. */
  public async list(
    projectId: string,
    query: AttachmentsQueryDto = {},
  ): Promise<AttachmentDto[]> {
    const rows = await this.repo.findByProject(projectId, {
      taskId: query.taskId,
      inboxItemId: query.inboxItemId,
    });
    return rows.map((row) => this.repo.toDto(row));
  }

  /**
   * Загружает файл в облачное хранилище студии (папка проекта → `Задачи` или `Материалы`)
   * и сохраняет метаданные в БД. При ошибке записи в БД удаляет загруженный файл в облаке.
   */
  public async uploadFile(
    projectId: string,
    userId: string,
    file: Express.Multer.File | undefined,
    dto: UploadAttachmentDto = {},
  ): Promise<AttachmentDto> {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new ValidationException('Файл не передан', null, ErrorCodes.VALIDATION);
    }

    const fileSize = Math.max(file.size ?? 0, file.buffer.length);
    if (fileSize > this.config.storageMaxUploadBytes) {
      throw new ValidationException(
        'Файл превышает допустимый размер',
        fileSize,
        ErrorCodes.FILE_TOO_LARGE,
      );
    }

    await this.assertTargetsBelongToProject(projectId, dto.taskId, dto.inboxItemId);

    const project = await this.repo.findProjectWithStudio(projectId);
    if (!project) {
      throw new NotFoundException('Проект не найден', projectId, ErrorCodes.PROJECT_NOT_FOUND);
    }

    const { provider, credentials } = await this.storage.resolveProviderForStudio(project.studioId);
    const fileName = normalizeUploadedFileName(file.originalname);
    const mimeType = (file.mimetype?.trim() || DEFAULT_MIME_TYPE).slice(0, MAX_MIME_TYPE_LENGTH);

    let uploadBuffer: Buffer | null = file.buffer;
    try {
      const folder = await provider.ensureProjectFolder({
        studioId: project.studioId,
        studioName: project.studioName,
        projectId: project.id,
        projectTitle: project.title,
        subfolder: dto.taskId ? FOLDER_TASKS : FOLDER_MATERIALS,
        credentials,
      });

      const uploaded = await provider.uploadFile({
        folderId: folder.folderId,
        fileName,
        mimeType,
        buffer: uploadBuffer,
        credentials,
      });

      try {
        const record = await this.repo.create({
          projectId,
          taskId: dto.taskId ?? null,
          inboxItemId: dto.inboxItemId ?? null,
          provider: uploaded.provider,
          providerFileId: uploaded.providerFileId,
          name: fileName,
          mimeType,
          sizeBytes: BigInt(uploaded.sizeBytes),
          webViewLink: uploaded.webViewLink,
          uploadedById: userId,
        });
        return this.repo.toDto(record);
      } catch (dbError: unknown) {
        try {
          await provider.deleteFile(uploaded.providerFileId, credentials);
        } catch (cleanupError: unknown) {
          AppLogger.getInstance().error(
            `Не удалось откатить загруженный файл ${uploaded.providerFileId} после ошибки БД: ${
              cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
            }`,
            AttachmentsService.name,
            cleanupError instanceof Error ? cleanupError.stack : undefined,
          );
        }
        throw dbError;
      }
    } finally {
      uploadBuffer = null;
    }
  }

  /**
   * Прикрепляет внешнюю ссылку (`http://` или `https://`) к проекту, задаче или материалу.
   */
  public async createExternalLink(
    projectId: string,
    userId: string,
    dto: CreateLinkAttachmentDto,
  ): Promise<AttachmentDto> {
    const parsedUrl = this.parseAllowedExternalUrl(dto.url);
    await this.assertTargetsBelongToProject(projectId, dto.taskId, dto.inboxItemId);

    const record = await this.repo.create({
      projectId,
      taskId: dto.taskId ?? null,
      inboxItemId: dto.inboxItemId ?? null,
      provider: StorageProvider.EXTERNAL_LINK,
      providerFileId: randomUUID(),
      name: dto.name.trim(),
      mimeType: EXTERNAL_LINK_MIME_TYPE,
      sizeBytes: 0n,
      webViewLink: parsedUrl,
      uploadedById: userId,
    });
    return this.repo.toDto(record);
  }

  /**
   * Удаляет вложение из БД и (для облачных файлов) пытается удалить файл у провайдера.
   * Недоступность облака логируется и не блокирует удаление записи из БД.
   */
  public async remove(projectId: string, attachmentId: string): Promise<void> {
    const attachment = await this.repo.findByIdInProject(projectId, attachmentId);
    if (!attachment) {
      throw new NotFoundException('Вложение не найдено', attachmentId, ErrorCodes.ATTACHMENT_NOT_FOUND);
    }

    const project = await this.repo.findProjectWithStudio(projectId);
    if (!project) {
      throw new NotFoundException('Проект не найден', projectId, ErrorCodes.PROJECT_NOT_FOUND);
    }

    await this.repo.delete(attachment.id);

    if (attachment.provider !== StorageProvider.EXTERNAL_LINK) {
      try {
        const { provider, credentials } = await this.storage.resolveProviderForStudio(
          project.studioId,
        );
        await provider.deleteFile(attachment.providerFileId, credentials);
      } catch (error: unknown) {
        AppLogger.getInstance().error(
          `Не удалось удалить файл ${attachment.providerFileId} из облачного хранилища: ${
            error instanceof Error ? error.message : String(error)
          }`,
          AttachmentsService.name,
          error instanceof Error ? error.stack : undefined,
        );
      }
    }
  }

  private parseAllowedExternalUrl(rawUrl: string): string {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new ValidationException(
        'Разрешены только ссылки http:// или https://',
        rawUrl,
        ErrorCodes.INVALID_EXTERNAL_URL,
      );
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new ValidationException(
        'Разрешены только ссылки http:// или https://',
        rawUrl,
        ErrorCodes.INVALID_EXTERNAL_URL,
      );
    }

    const normalized = parsed.toString();
    if (normalized.length > MAX_EXTERNAL_URL_LENGTH) {
      throw new ValidationException(
        'Ссылка превышает допустимую длину (1000 символов)',
        rawUrl,
        ErrorCodes.INVALID_EXTERNAL_URL,
      );
    }

    return normalized;
  }

  private async assertTargetsBelongToProject(
    projectId: string,
    taskId?: string,
    inboxItemId?: string,
  ): Promise<void> {
    if (taskId) {
      const taskExists = await this.repo.taskExistsInProject(projectId, taskId);
      if (!taskExists) {
        throw new NotFoundException('Задача не найдена', taskId, ErrorCodes.TASK_NOT_FOUND);
      }
    }

    if (inboxItemId) {
      const inboxItemExists = await this.repo.inboxItemExistsInProject(projectId, inboxItemId);
      if (!inboxItemExists) {
        throw new NotFoundException(
          'Материал не найден',
          inboxItemId,
          ErrorCodes.INBOX_ITEM_NOT_FOUND,
        );
      }
    }
  }
}
