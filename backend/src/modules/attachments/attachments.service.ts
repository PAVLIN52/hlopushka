import { randomUUID } from 'node:crypto';

import { Inject, Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import type {} from 'multer';

import {
  AttachmentDto,
  BoardEvent,
  ResumableUploadSessionDto,
  StorageProvider,
} from '@hlopushka/shared';

import {
  ConflictException,
  ErrorCodes,
  NotFoundException,
  ValidationException,
} from '@/core/exceptions';
import { BoardEventBus, IObserver } from '@/core/patterns/observer';
import type { IStorageFolderMeta } from '@/core/patterns/proxy';
import { AppLogger } from '@/core/patterns/singleton';

import { APP_CONFIG, AppConfig } from '@/config/app.config';

import { IResolvedStorageProvider, StorageService } from '@/modules/storage/storage.service';

import { AttachmentsRepository } from './attachments.repository';
import { AttachmentsQueryDto } from './dto/attachments-query.dto';
import { CompleteResumableUploadRequestDto } from './dto/complete-resumable-upload.dto';
import { CreateLinkAttachmentDto } from './dto/create-link-attachment.dto';
import { DeleteFolderAttachmentsQueryDto } from './dto/delete-folder-attachments.dto';
import { InitResumableUploadRequestDto } from './dto/init-resumable-upload.dto';
import { UploadAttachmentDto } from './dto/upload-attachment.dto';

const DEFAULT_MIME_TYPE = 'application/octet-stream';
const EXTERNAL_LINK_MIME_TYPE = 'text/uri-list';
const DEFAULT_FILE_NAME = 'file';
const MAX_FILE_NAME_LENGTH = 255;
const MAX_MIME_TYPE_LENGTH = 150;
const MAX_EXTERNAL_URL_LENGTH = 1000;
const MAX_RELATIVE_PATH_LENGTH = 500;
const MAX_RELATIVE_PATH_DEPTH = 10;
const UPLOAD_SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_SESSIONS_PER_USER = 20;
const MAX_GLOBAL_SESSIONS = 200;
const MAX_SYNC_CLOUD_DELETIONS_PER_FOLDER = 100;
const CLOUD_DELETION_CONCURRENCY = 4;
const FOLDER_TASKS = 'Задачи';
const FOLDER_MATERIALS = 'Материалы';
const GOOGLE_DRIVE_FOLDER_LINK_RE = /^https:\/\/drive\.google\.com\/drive\/folders\/([^/?#]+)/;

/** Активная серверная сессия прямой чанковой загрузки файла. */
interface IActiveUploadSession {
  readonly sessionId: string;
  readonly projectId: string;
  readonly studioId: string;
  readonly userId: string;
  readonly taskId: string | null;
  readonly inboxItemId: string | null;
  readonly targetFolderId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly relativePath: string | null;
  readonly folderWebViewLink: string | null;
  readonly provider: StorageProvider;
  readonly uploadUrl: string;
  readonly providerSessionId?: string;
  readonly expiresAt: Date;
}

/** Результат нормализации относительного пути файла внутри загружаемой папки. */
interface INormalizedRelativePath {
  readonly relativePath: string | null;
  readonly folderSegments: string[];
  readonly topFolderName: string | null;
}

/** Проверяет наличие нулевого байта или управляющих ASCII-символов в строке. */
function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Нормализует и валидирует относительный путь файла при загрузке целой папки
 * (например `День 1/Камера A/A001.mp4`), блокируя path traversal и управляющие символы.
 */
function normalizeRelativePath(raw?: string): INormalizedRelativePath {
  if (raw === undefined || raw.length === 0) {
    return { relativePath: null, folderSegments: [], topFolderName: null };
  }

  if (hasControlChars(raw) || raw.length > MAX_RELATIVE_PATH_LENGTH) {
    throw new ValidationException(
      'Недопустимый относительный путь файла',
      null,
      ErrorCodes.VALIDATION,
    );
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { relativePath: null, folderSegments: [], topFolderName: null };
  }

  const normalizedSlashes = trimmed.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const segments = normalizedSlashes
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);

  if (segments.length > MAX_RELATIVE_PATH_DEPTH) {
    throw new ValidationException(
      'Недопустимый относительный путь файла',
      null,
      ErrorCodes.VALIDATION,
    );
  }

  for (const segment of segments) {
    if (segment === '.' || segment === '..' || hasControlChars(segment)) {
      throw new ValidationException(
        'Недопустимый относительный путь файла',
        null,
        ErrorCodes.VALIDATION,
      );
    }
  }

  if (segments.length <= 1) {
    return { relativePath: null, folderSegments: [], topFolderName: null };
  }

  const relativePath = segments.join('/');
  if (relativePath.length > MAX_RELATIVE_PATH_LENGTH) {
    throw new ValidationException(
      'Недопустимый относительный путь файла',
      null,
      ErrorCodes.VALIDATION,
    );
  }

  return {
    relativePath,
    folderSegments: segments.slice(0, -1),
    topFolderName: segments[0] ?? null,
  };
}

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
export class AttachmentsService implements OnModuleInit, OnModuleDestroy {
  private readonly uploadSessions = new Map<string, IActiveUploadSession>();
  private unsubscribeBeforeDisconnect: (() => void) | null = null;
  private readonly boardObserver: IObserver<BoardEvent> = {
    update: (event: BoardEvent) => this.handleBoardEvent(event),
  };

  constructor(
    private readonly repo: AttachmentsRepository,
    private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() private readonly events?: BoardEventBus,
  ) {}

  /** Подписывается на события отзыва прав и отключения/замены хранилища студии. */
  public onModuleInit(): void {
    this.events?.subscribe(this.boardObserver);
    this.unsubscribeBeforeDisconnect = this.storage.registerBeforeDisconnectListener((studioId) =>
      this.abortSessionsForStudio(studioId),
    );
  }

  /** Детерминированно очищает подписки и активные resumable-сессии при остановке модуля (принцип IV). */
  public onModuleDestroy(): void {
    this.events?.unsubscribe(this.boardObserver);
    this.unsubscribeBeforeDisconnect?.();
    this.unsubscribeBeforeDisconnect = null;
    this.uploadSessions.clear();
  }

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
   * Открывает resumable-сессию прямой чанковой загрузки файла (включая сохранение
   * вложенной иерархии папок через `relativePath`).
   */
  public async initResumableUpload(
    projectId: string,
    userId: string,
    dto: InitResumableUploadRequestDto,
    clientOrigin?: string,
  ): Promise<ResumableUploadSessionDto> {
    this.sweepExpiredSessions();
    this.assertSessionCapacity(userId);

    if (!Number.isFinite(dto.sizeBytes) || dto.sizeBytes <= 0) {
      throw new ValidationException(
        'Размер файла должен быть больше 0 байт',
        dto.sizeBytes,
        ErrorCodes.VALIDATION,
      );
    }

    if (dto.sizeBytes > this.config.storageMaxResumableUploadBytes) {
      throw new ValidationException(
        'Файл превышает допустимый размер',
        dto.sizeBytes,
        ErrorCodes.FILE_TOO_LARGE,
      );
    }

    const { relativePath, folderSegments, topFolderName } = normalizeRelativePath(dto.relativePath);
    await this.assertTargetsBelongToProject(projectId, dto.taskId, dto.inboxItemId);

    const project = await this.repo.findProjectWithStudio(projectId);
    if (!project) {
      throw new NotFoundException('Проект не найден', projectId, ErrorCodes.PROJECT_NOT_FOUND);
    }

    const { provider, credentials } = await this.storage.resolveProviderForStudio(project.studioId);
    const fileName = normalizeUploadedFileName(dto.fileName);
    const mimeType = (
      dto.mimeType?.replace(/[\r\n\0]+/g, '').trim() || DEFAULT_MIME_TYPE
    ).slice(0, MAX_MIME_TYPE_LENGTH);
    const baseFolder = dto.taskId ? FOLDER_TASKS : FOLDER_MATERIALS;

    let targetFolder: IStorageFolderMeta;
    let folderWebViewLink: string | null = null;

    if (folderSegments.length > 0 && topFolderName) {
      const topFolder = await provider.ensureProjectFolder({
        studioId: project.studioId,
        studioName: project.studioName,
        projectId: project.id,
        projectTitle: project.title,
        subfolder: baseFolder,
        subfolderSegments: [topFolderName],
        credentials,
      });
      folderWebViewLink = topFolder.webViewLink ?? null;

      if (folderSegments.length > 1) {
        targetFolder = await provider.ensureProjectFolder({
          studioId: project.studioId,
          studioName: project.studioName,
          projectId: project.id,
          projectTitle: project.title,
          subfolder: baseFolder,
          subfolderSegments: folderSegments,
          credentials,
        });
      } else {
        targetFolder = topFolder;
      }
    } else {
      targetFolder = await provider.ensureProjectFolder({
        studioId: project.studioId,
        studioName: project.studioName,
        projectId: project.id,
        projectTitle: project.title,
        subfolder: baseFolder,
        credentials,
      });
    }

    const origin = this.resolveClientOrigin(clientOrigin);
    const init = await provider.initiateResumableUpload({
      folderId: targetFolder.folderId,
      fileName,
      mimeType,
      sizeBytes: dto.sizeBytes,
      clientOrigin: origin,
      credentials,
    });

    const sessionId = randomUUID();
    const expiresAt = new Date(Date.now() + UPLOAD_SESSION_TTL_MS);
    const session: IActiveUploadSession = {
      sessionId,
      projectId,
      studioId: project.studioId,
      userId,
      taskId: dto.taskId ?? null,
      inboxItemId: dto.inboxItemId ?? null,
      targetFolderId: targetFolder.folderId,
      fileName,
      mimeType,
      sizeBytes: dto.sizeBytes,
      relativePath,
      folderWebViewLink,
      provider: init.provider,
      uploadUrl: init.uploadUrl,
      providerSessionId: init.providerSessionId,
      expiresAt,
    };

    this.sweepExpiredSessions();
    try {
      this.assertSessionCapacity(userId);
    } catch (capError: unknown) {
      await this.abortProviderSession(session);
      throw capError;
    }

    this.uploadSessions.set(sessionId, session);

    return {
      sessionId,
      provider: init.provider,
      uploadUrl: init.uploadUrl,
      directToProvider: init.directToProvider,
      chunkSizeBytes: init.chunkSizeBytes,
      folderWebViewLink,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * Верифицирует загруженный через resumable-сессию файл у провайдера и создаёт запись вложения.
   * Сессия одноразовая; при ошибке записи в БД удаляется только вновь загруженный файл (никогда
   * не удаляются уже привязанные вложения).
   */
  public async completeResumableUpload(
    projectId: string,
    userId: string,
    sessionId: string,
    dto: CompleteResumableUploadRequestDto = {},
  ): Promise<AttachmentDto> {
    const session = this.uploadSessions.get(sessionId);
    if (!session || session.projectId !== projectId || session.userId !== userId) {
      throw new NotFoundException(
        'Сессия загрузки не найдена',
        sessionId,
        ErrorCodes.UPLOAD_SESSION_NOT_FOUND,
      );
    }

    const nowMs = Date.now();
    if (session.expiresAt.getTime() < nowMs) {
      this.uploadSessions.delete(sessionId);
      this.sweepExpiredSessions(nowMs);
      await this.abortProviderSession(session);
      throw new ValidationException(
        'Сессия загрузки истекла',
        sessionId,
        ErrorCodes.UPLOAD_SESSION_EXPIRED,
      );
    }

    this.uploadSessions.delete(sessionId);
    this.sweepExpiredSessions(nowMs);

    const requestedProviderFileId = dto.providerFileId?.trim() || undefined;
    if (requestedProviderFileId) {
      const alreadyBound = await this.repo.existsByProviderFileId(requestedProviderFileId);
      if (alreadyBound) {
        await this.abortProviderSession(session);
        throw new ConflictException(
          'Файл уже привязан к другому вложению',
          requestedProviderFileId,
          ErrorCodes.VALIDATION,
        );
      }
    }

    const { provider, credentials } = await this.storage.resolveProviderForStudio(session.studioId);
    let uploaded;
    try {
      uploaded = await provider.verifyResumableUpload({
        expectedFolderId: session.targetFolderId,
        expectedSizeBytes: session.sizeBytes,
        fileName: session.fileName,
        mimeType: session.mimeType,
        providerFileId: requestedProviderFileId,
        providerSessionId: session.providerSessionId,
        credentials,
      });
    } catch (verifyError: unknown) {
      await this.abortProviderSession(session);
      throw verifyError;
    }

    if (!requestedProviderFileId || uploaded.providerFileId !== requestedProviderFileId) {
      const alreadyBound = await this.repo.existsByProviderFileId(uploaded.providerFileId);
      if (alreadyBound) {
        throw new ConflictException(
          'Файл уже привязан к другому вложению',
          uploaded.providerFileId,
          ErrorCodes.VALIDATION,
        );
      }
    }

    const isNewlyUploaded = true;
    try {
      const record = await this.repo.create({
        projectId,
        taskId: session.taskId,
        inboxItemId: session.inboxItemId,
        provider: uploaded.provider,
        providerFileId: uploaded.providerFileId,
        name: session.fileName,
        relativePath: session.relativePath,
        folderWebViewLink: session.folderWebViewLink,
        mimeType: session.mimeType,
        sizeBytes: BigInt(uploaded.sizeBytes),
        webViewLink: uploaded.webViewLink,
        uploadedById: userId,
      });
      return this.repo.toDto(record);
    } catch (dbError: unknown) {
      if (isNewlyUploaded) {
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
      }
      throw dbError;
    }
  }

  /**
   * Отменяет активную resumable-сессию и очищает незавершённый файл у провайдера.
   * Идемпотентна: неизвестная или чужая сессия тихо игнорируется.
   */
  public async abortResumableUpload(
    projectId: string,
    userId: string,
    sessionId: string,
  ): Promise<void> {
    const session = this.uploadSessions.get(sessionId);
    if (!session || session.projectId !== projectId || session.userId !== userId) {
      return;
    }

    this.uploadSessions.delete(sessionId);
    await this.abortProviderSession(session);
  }

  /**
   * Отменяет все активные resumable-сессии указанной студии (вызывается перед отключением
   * или заменой подключения Google Диска, чтобы отмена прошла со старыми учётными данными).
   */
  public async abortSessionsForStudio(studioId: string): Promise<void> {
    const targetStudioId = studioId.toLowerCase();
    const toAbort: IActiveUploadSession[] = [];
    for (const [id, session] of this.uploadSessions.entries()) {
      if (session.studioId.toLowerCase() === targetStudioId) {
        this.uploadSessions.delete(id);
        toAbort.push(session);
      }
    }

    await this.abortSessionsBatch(toAbort);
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

  /**
   * Удаляет загруженную папку целиком: все её вложения в БД и файлы (или саму папку целиком)
   * в облачном хранилище. Если на ту же папку Google Диска ссылаются другие задачи/материалы
   * проекта, удаляются только файлы целевой группы.
   */
  public async removeFolder(
    projectId: string,
    query: DeleteFolderAttachmentsQueryDto,
  ): Promise<void> {
    const folderName = query.folderName.trim();
    if (
      folderName.length === 0 ||
      folderName === '.' ||
      folderName === '..' ||
      /[/\\\0\r\n]/.test(folderName)
    ) {
      throw new ValidationException('Некорректное название папки', folderName, ErrorCodes.VALIDATION);
    }

    const project = await this.repo.findProjectWithStudio(projectId);
    if (!project) {
      throw new NotFoundException('Проект не найден', projectId, ErrorCodes.PROJECT_NOT_FOUND);
    }

    const scoped = await this.repo.findByProject(projectId, {
      taskId: query.taskId,
      inboxItemId: query.inboxItemId,
    });
    const folderPrefix = `${folderName}/`;
    const folderItems = scoped.filter((row) => row.relativePath?.startsWith(folderPrefix));

    if (folderItems.length === 0) {
      throw new NotFoundException('Папка не найдена', folderName, ErrorCodes.ATTACHMENT_NOT_FOUND);
    }

    const idsToDelete = folderItems.map((row) => row.id);
    const folderLink = folderItems.find((row) => row.folderWebViewLink)?.folderWebViewLink ?? null;
    const driveFolderMatch = folderLink ? GOOGLE_DRIVE_FOLDER_LINK_RE.exec(folderLink) : null;
    const googleDriveFolderId = driveFolderMatch?.[1] ? decodeURIComponent(driveFolderMatch[1]) : null;

    let canDeleteWholeDriveFolder = false;
    if (folderLink && googleDriveFolderId) {
      const otherRefs = await this.repo.countOtherAttachmentsWithFolderLink(
        projectId,
        folderLink,
        idsToDelete,
      );
      canDeleteWholeDriveFolder = otherRefs === 0;
    }

    await this.repo.deleteManyByIds(idsToDelete);

    const cloudItems = folderItems.filter((row) => row.provider !== StorageProvider.EXTERNAL_LINK);
    if (cloudItems.length === 0) return;

    try {
      const { provider, credentials } = await this.storage.resolveProviderForStudio(
        project.studioId,
      );

      if (canDeleteWholeDriveFolder && googleDriveFolderId && provider.provider === StorageProvider.GOOGLE_DRIVE) {
        await provider.deleteFile(googleDriveFolderId, credentials);
      } else {
        const itemsToDelete = cloudItems.slice(0, MAX_SYNC_CLOUD_DELETIONS_PER_FOLDER);
        if (cloudItems.length > MAX_SYNC_CLOUD_DELETIONS_PER_FOLDER) {
          AppLogger.getInstance().warn(
            `Папка «${folderName}» содержит ${cloudItems.length} файлов; синхронно удаляются первые ${MAX_SYNC_CLOUD_DELETIONS_PER_FOLDER}`,
            AttachmentsService.name,
          );
        }

        let cursor = 0;
        const workerCount = Math.min(CLOUD_DELETION_CONCURRENCY, itemsToDelete.length);
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (cursor < itemsToDelete.length) {
              const index = cursor;
              cursor += 1;
              const item = itemsToDelete[index];
              if (!item) continue;
              try {
                await provider.deleteFile(item.providerFileId, credentials);
              } catch (fileError: unknown) {
                AppLogger.getInstance().error(
                  `Не удалось удалить файл ${item.providerFileId} при удалении папки «${folderName}»: ${
                    fileError instanceof Error ? fileError.message : String(fileError)
                  }`,
                  AttachmentsService.name,
                  fileError instanceof Error ? fileError.stack : undefined,
                );
              }
            }
          }),
        );
      }

      provider.invalidateStudioCache(project.studioId);
    } catch (error: unknown) {
      AppLogger.getInstance().error(
        `Не удалось очистить папку «${folderName}» в облачном хранилище: ${
          error instanceof Error ? error.message : String(error)
        }`,
        AttachmentsService.name,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  private assertSessionCapacity(userId: string): void {
    if (this.uploadSessions.size >= MAX_GLOBAL_SESSIONS) {
      throw new ValidationException(
        'Достигнут общий лимит активных сессий загрузки. Попробуйте позже.',
        MAX_GLOBAL_SESSIONS,
        ErrorCodes.VALIDATION,
      );
    }

    let userSessionsCount = 0;
    for (const active of this.uploadSessions.values()) {
      if (active.userId === userId) {
        userSessionsCount += 1;
      }
    }

    if (userSessionsCount >= MAX_SESSIONS_PER_USER) {
      throw new ValidationException(
        'Превышен лимит одновременных загрузок пользователя',
        MAX_SESSIONS_PER_USER,
        ErrorCodes.VALIDATION,
      );
    }
  }

  private sweepExpiredSessions(nowMs = Date.now()): void {
    const expired: IActiveUploadSession[] = [];
    for (const [id, session] of this.uploadSessions.entries()) {
      if (session.expiresAt.getTime() < nowMs) {
        this.uploadSessions.delete(id);
        expired.push(session);
      }
    }
    if (expired.length > 0) {
      void this.abortSessionsBatch(expired);
    }
  }

  private async handleBoardEvent(event: BoardEvent): Promise<void> {
    if (event.type !== 'member.removed' && event.type !== 'access.changed') {
      return;
    }

    const payload = event.payload as { userId?: unknown } | null | undefined;
    const rawUserId = typeof payload?.userId === 'string' ? payload.userId.trim() : '';
    if (!rawUserId) {
      return;
    }

    const targetUserId = rawUserId.toLowerCase();
    const targetProjectId = event.projectId?.trim().toLowerCase() || null;

    const toAbort: IActiveUploadSession[] = [];
    for (const [id, session] of this.uploadSessions.entries()) {
      if (session.userId.toLowerCase() !== targetUserId) {
        continue;
      }
      if (targetProjectId && session.projectId.toLowerCase() !== targetProjectId) {
        continue;
      }
      this.uploadSessions.delete(id);
      toAbort.push(session);
    }

    await this.abortSessionsBatch(toAbort);
  }

  private async abortProviderSession(session: IActiveUploadSession): Promise<void> {
    await this.abortSessionsBatch([session]);
  }

  private async abortSessionsBatch(sessions: readonly IActiveUploadSession[]): Promise<void> {
    if (sessions.length === 0) {
      return;
    }

    const byStudio = new Map<string, IActiveUploadSession[]>();
    for (const session of sessions) {
      const list = byStudio.get(session.studioId) ?? [];
      list.push(session);
      byStudio.set(session.studioId, list);
    }

    await Promise.all(
      [...byStudio.entries()].map(async ([studioId, studioSessions]) => {
        let resolved: IResolvedStorageProvider;
        try {
          resolved = await this.storage.resolveProviderForStudio(studioId);
        } catch (error: unknown) {
          AppLogger.getInstance().warn(
            `Не удалось получить провайдера для отмены resumable-сессий студии ${studioId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
            AttachmentsService.name,
          );
          return;
        }

        await Promise.all(
          studioSessions.map(async (session) => {
            try {
              await resolved.provider.abortResumableUpload({
                uploadUrl: session.uploadUrl,
                providerSessionId: session.providerSessionId,
                credentials: resolved.credentials,
              });
            } catch (error: unknown) {
              AppLogger.getInstance().warn(
                `Не удалось отменить resumable-сессию ${session.sessionId} у провайдера: ${
                  error instanceof Error ? error.message : String(error)
                }`,
                AttachmentsService.name,
              );
            }
          }),
        );
      }),
    );
  }

  private resolveClientOrigin(clientOrigin?: string): string {
    const trimmed = clientOrigin?.trim();
    if (trimmed && (trimmed.startsWith('http://') || trimmed.startsWith('https://'))) {
      return trimmed;
    }
    return this.config.frontendOrigin;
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
