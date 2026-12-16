import { StorageProvider } from '@hlopushka/shared';

import {
  ConflictException,
  ErrorCodes,
  NotFoundException,
  ValidationException,
} from '@/core/exceptions';
import { BoardEventBus } from '@/core/patterns/observer';
import { AppLogger } from '@/core/patterns/singleton';

import { AppConfig } from '@/config/app.config';
import {
  IAbortResumableUploadInput,
  IEnsureProjectFolderInput,
  IInitiateResumableUploadInput,
  IResumableUploadInitResult,
  IStorageCredentials,
  IStorageProvider,
  IUploadedFileResult,
  IUploadFileInput,
  IVerifyResumableUploadInput,
} from '@/infrastructure/storage';

import {
  BeforeStorageDisconnectListener,
  IResolvedStorageProvider,
  StorageService,
} from '@/modules/storage/storage.service';

import {
  AttachmentFilter,
  AttachmentRecord,
  AttachmentsRepository,
  CreateAttachmentData,
  ProjectWithStudio,
  toAttachmentDto,
} from './attachments.repository';
import { AttachmentsService } from './attachments.service';

const STUDIO_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_1 = '22222222-2222-4222-8222-222222222222';
const PROJECT_2 = '33333333-3333-4333-8333-333333333333';
const TASK_1 = '44444444-4444-4444-8444-444444444444';
const TASK_OTHER_PROJECT = '55555555-5555-4555-8555-555555555555';
const INBOX_1 = '66666666-6666-4666-8666-666666666666';
const INBOX_OTHER_PROJECT = '77777777-7777-4777-8777-777777777777';
const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_USER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const NOW = new Date('2026-12-15T18:00:00.000Z');
const MAX_UPLOAD_BYTES = 1024;
const MAX_RESUMABLE_UPLOAD_BYTES = 10 * 1024 * 1024;

function buildTestConfig(): AppConfig {
  return {
    port: 4000,
    databaseUrl: 'postgresql://test:test@localhost:5432/test',
    jwtAccessSecret: 'a'.repeat(32),
    jwtRefreshSecret: 'b'.repeat(32),
    encryptionKey: 'c'.repeat(32),
    frontendOrigin: 'http://localhost:3000',
    publicApiUrl: 'http://localhost:4000/api',
    storageMaxUploadBytes: MAX_UPLOAD_BYTES,
    storageMaxResumableUploadBytes: MAX_RESUMABLE_UPLOAD_BYTES,
    googleDrive: null,
    telegram: null,
    gemini: null,
    geminiBaseUrl: 'https://generativelanguage.googleapis.com',
    geminiAllowServerFallback: false,
    smtp: null,
    isProduction: false,
  };
}

function makeMulterFile(overrides: Partial<Express.Multer.File> = {}): Express.Multer.File {
  const buffer = overrides.buffer ?? Buffer.from('hello world', 'utf8');
  return {
    fieldname: 'file',
    originalname: 'brief.pdf',
    encoding: '7bit',
    mimetype: 'application/pdf',
    size: overrides.size ?? buffer.length,
    stream: undefined as unknown as Express.Multer.File['stream'],
    destination: '',
    filename: '',
    path: '',
    buffer,
    ...overrides,
  };
}

class FakeAttachmentsRepository {
  public readonly store = new Map<string, AttachmentRecord>();
  public readonly projects = new Map<string, ProjectWithStudio>([
    [
      PROJECT_1,
      { id: PROJECT_1, title: 'Рекламный ролик', studioId: STUDIO_ID, studioName: 'Студия Кадр' },
    ],
  ]);
  public readonly tasksByProject = new Map<string, Set<string>>([
    [PROJECT_1, new Set([TASK_1])],
    [PROJECT_2, new Set([TASK_OTHER_PROJECT])],
  ]);
  public readonly inboxByProject = new Map<string, Set<string>>([
    [PROJECT_1, new Set([INBOX_1])],
    [PROJECT_2, new Set([INBOX_OTHER_PROJECT])],
  ]);
  public failNextCreateWith: Error | null = null;
  private counter = 0;

  public async findById(id: string): Promise<AttachmentRecord | null> {
    return this.store.get(id) ?? null;
  }

  public async findByIdInProject(
    projectId: string,
    attachmentId: string,
  ): Promise<AttachmentRecord | null> {
    const found = this.store.get(attachmentId);
    return found && found.projectId === projectId ? found : null;
  }

  public async findByProject(
    projectId: string,
    filter?: AttachmentFilter,
  ): Promise<AttachmentRecord[]> {
    return [...this.store.values()]
      .filter((row) => {
        if (row.projectId !== projectId) return false;
        if (filter?.taskId !== undefined && row.taskId !== filter.taskId) return false;
        if (filter?.inboxItemId !== undefined && row.inboxItemId !== filter.inboxItemId) return false;
        return true;
      })
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  public async create(data: CreateAttachmentData): Promise<AttachmentRecord> {
    if (this.failNextCreateWith) {
      const error = this.failNextCreateWith;
      this.failNextCreateWith = null;
      throw error;
    }

    this.counter += 1;
    const id = `99999999-9999-4999-8999-${String(this.counter).padStart(12, '0')}`;
    const record: AttachmentRecord = {
      id,
      projectId: data.projectId,
      taskId: data.taskId ?? null,
      inboxItemId: data.inboxItemId ?? null,
      provider: data.provider,
      providerFileId: data.providerFileId,
      name: data.name,
      relativePath: data.relativePath ?? null,
      folderWebViewLink: data.folderWebViewLink ?? null,
      mimeType: data.mimeType,
      sizeBytes: data.sizeBytes,
      webViewLink: data.webViewLink,
      uploadedBy: { id: data.uploadedById, name: 'Аня' },
      createdAt: new Date(NOW.getTime() + this.counter * 1000),
    };
    this.store.set(id, record);
    return record;
  }

  public async delete(id: string): Promise<void> {
    if (!this.store.has(id)) {
      throw new NotFoundException('Вложение не найдено', id, ErrorCodes.ATTACHMENT_NOT_FOUND);
    }
    this.store.delete(id);
  }

  public async deleteManyByIds(ids: readonly string[]): Promise<number> {
    let deleted = 0;
    for (const id of ids) {
      if (this.store.delete(id)) deleted += 1;
    }
    return deleted;
  }

  public async countOtherAttachmentsWithFolderLink(
    projectId: string,
    folderWebViewLink: string,
    excludeIds: readonly string[],
  ): Promise<number> {
    const excluded = new Set(excludeIds);
    let count = 0;
    for (const row of this.store.values()) {
      if (
        row.projectId === projectId &&
        row.folderWebViewLink === folderWebViewLink &&
        !excluded.has(row.id)
      ) {
        count += 1;
      }
    }
    return count;
  }

  public async findProjectWithStudio(projectId: string): Promise<ProjectWithStudio | null> {
    return this.projects.get(projectId) ?? null;
  }

  public async existsByProviderFileId(providerFileId: string): Promise<boolean> {
    for (const row of this.store.values()) {
      if (row.providerFileId === providerFileId) {
        return true;
      }
    }
    return false;
  }

  public async taskExistsInProject(projectId: string, taskId: string): Promise<boolean> {
    return this.tasksByProject.get(projectId)?.has(taskId) ?? false;
  }

  public async inboxItemExistsInProject(projectId: string, inboxItemId: string): Promise<boolean> {
    return this.inboxByProject.get(projectId)?.has(inboxItemId) ?? false;
  }

  public toDto(row: AttachmentRecord) {
    return toAttachmentDto(row);
  }
}

class FakeStorageProvider implements IStorageProvider {
  public readonly provider = StorageProvider.GOOGLE_DRIVE;
  public readonly ensureFolderCalls: IEnsureProjectFolderInput[] = [];
  public readonly uploadCalls: IUploadFileInput[] = [];
  public readonly initResumableCalls: IInitiateResumableUploadInput[] = [];
  public readonly verifyResumableCalls: IVerifyResumableUploadInput[] = [];
  public readonly abortResumableCalls: IAbortResumableUploadInput[] = [];
  public readonly deletedCalls: Array<{ fileId: string; credentials: IStorageCredentials }> = [];
  public failDeleteWith: Error | null = null;
  public failAbortWith: Error | null = null;
  public failVerifyWith: Error | null = null;
  public maxConcurrentDeletes = 0;
  private inFlightDeletes = 0;
  private uploadCounter = 0;
  private resumableCounter = 0;

  public async ensureProjectFolder(input: IEnsureProjectFolderInput) {
    this.ensureFolderCalls.push(input);
    const segmentSuffix =
      input.subfolderSegments && input.subfolderSegments.length > 0
        ? `/${input.subfolderSegments.join('/')}`
        : '';
    const folderId = `folder-${input.subfolder ?? 'root'}${segmentSuffix}`;
    return {
      folderId,
      name: `${input.studioName}/${input.projectTitle}/${input.subfolder ?? ''}${segmentSuffix}`,
      webViewLink: `https://drive.google.com/drive/folders/${encodeURIComponent(folderId)}`,
    };
  }

  public async uploadFile(input: IUploadFileInput): Promise<IUploadedFileResult> {
    this.uploadCalls.push(input);
    this.uploadCounter += 1;
    const fileId = `drive-file-${this.uploadCounter}`;
    return {
      provider: this.provider,
      providerFileId: fileId,
      webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
      sizeBytes: input.buffer.length,
    };
  }

  public async initiateResumableUpload(
    input: IInitiateResumableUploadInput,
  ): Promise<IResumableUploadInitResult> {
    this.initResumableCalls.push(input);
    this.resumableCounter += 1;
    return {
      provider: this.provider,
      uploadUrl: `https://www.googleapis.com/upload/drive/v3/files?uploadId=session-${this.resumableCounter}`,
      directToProvider: true,
      chunkSizeBytes: 8 * 1024 * 1024,
      providerSessionId: `provider-session-${this.resumableCounter}`,
    };
  }

  public async verifyResumableUpload(
    input: IVerifyResumableUploadInput,
  ): Promise<IUploadedFileResult> {
    this.verifyResumableCalls.push(input);
    if (this.failVerifyWith) {
      throw this.failVerifyWith;
    }
    this.uploadCounter += 1;
    const fileId = input.providerFileId ?? `drive-resumable-${this.uploadCounter}`;
    return {
      provider: this.provider,
      providerFileId: fileId,
      webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
      sizeBytes: input.expectedSizeBytes,
    };
  }

  public async abortResumableUpload(input: IAbortResumableUploadInput): Promise<void> {
    this.abortResumableCalls.push(input);
    if (this.failAbortWith) {
      throw this.failAbortWith;
    }
  }

  public async deleteFile(providerFileId: string, credentials: IStorageCredentials): Promise<void> {
    this.inFlightDeletes += 1;
    this.maxConcurrentDeletes = Math.max(this.maxConcurrentDeletes, this.inFlightDeletes);
    this.deletedCalls.push({ fileId: providerFileId, credentials });
    try {
      await Promise.resolve();
      if (this.failDeleteWith) {
        throw this.failDeleteWith;
      }
    } finally {
      this.inFlightDeletes -= 1;
    }
  }

  public invalidateStudioCache(): void {}
  public dispose(): void {}
}

describe('AttachmentsService', () => {
  let repo: FakeAttachmentsRepository;
  let provider: FakeStorageProvider;
  let disconnectListeners: Set<BeforeStorageDisconnectListener>;
  let storageService: {
    resolveProviderForStudio: jest.Mock<Promise<IResolvedStorageProvider>, [string]>;
    registerBeforeDisconnectListener: jest.Mock<() => void, [BeforeStorageDisconnectListener]>;
    triggerBeforeDisconnect: (studioId: string) => Promise<void>;
  };
  let events: BoardEventBus;
  let service: AttachmentsService;
  const credentials: IStorageCredentials = {
    provider: StorageProvider.GOOGLE_DRIVE,
    refreshToken: 'test-refresh-token',
    rootFolderId: 'root-folder-1',
    rootFolderName: 'Хлопушка',
  };

  beforeEach(() => {
    repo = new FakeAttachmentsRepository();
    provider = new FakeStorageProvider();
    disconnectListeners = new Set();
    storageService = {
      resolveProviderForStudio: jest.fn(async (_studioId: string) => ({ provider, credentials })),
      registerBeforeDisconnectListener: jest.fn((listener: BeforeStorageDisconnectListener) => {
        disconnectListeners.add(listener);
        return () => {
          disconnectListeners.delete(listener);
        };
      }),
      triggerBeforeDisconnect: async (studioId: string) => {
        await Promise.all([...disconnectListeners].map((listener) => listener(studioId)));
      },
    };
    events = new BoardEventBus();
    service = new AttachmentsService(
      repo as unknown as AttachmentsRepository,
      storageService as unknown as StorageService,
      buildTestConfig(),
      events,
    );
    service.onModuleInit();
  });

  afterEach(() => {
    service.onModuleDestroy();
    AppLogger.getInstance().setSink(null);
  });

  describe('uploadFile', () => {
    it('загружает файл в подпапку «Материалы», нормализует кириллицу из latin1 и сохраняет DTO с number sizeBytes', async () => {
      const latin1Name = Buffer.from('Сценарий_v2.pdf', 'utf8').toString('latin1');
      const file = makeMulterFile({
        originalname: latin1Name,
        mimetype: 'application/pdf',
        buffer: Buffer.from('PDF-content', 'utf8'),
      });

      const dto = await service.uploadFile(PROJECT_1, USER_ID, file, { inboxItemId: INBOX_1 });

      expect(provider.ensureFolderCalls).toHaveLength(1);
      expect(provider.ensureFolderCalls[0]).toMatchObject({
        studioId: STUDIO_ID,
        studioName: 'Студия Кадр',
        projectId: PROJECT_1,
        projectTitle: 'Рекламный ролик',
        subfolder: 'Материалы',
        credentials,
      });
      expect(provider.uploadCalls[0]).toMatchObject({
        folderId: 'folder-Материалы',
        fileName: 'Сценарий_v2.pdf',
        mimeType: 'application/pdf',
      });
      expect(dto).toMatchObject({
        projectId: PROJECT_1,
        taskId: null,
        inboxItemId: INBOX_1,
        provider: StorageProvider.GOOGLE_DRIVE,
        providerFileId: 'drive-file-1',
        name: 'Сценарий_v2.pdf',
        mimeType: 'application/pdf',
        sizeBytes: Buffer.byteLength('PDF-content', 'utf8'),
        webViewLink: 'https://drive.google.com/file/d/drive-file-1/view',
        uploadedBy: { id: USER_ID, name: 'Аня' },
      });
    });

    it('загружает файл задачи в подпапку «Задачи» и не портит уже корректное UTF-8 имя', async () => {
      const file = makeMulterFile({ originalname: 'Раскадровка.png', mimetype: 'image/png' });

      const dto = await service.uploadFile(PROJECT_1, USER_ID, file, { taskId: TASK_1 });

      expect(provider.ensureFolderCalls[0]?.subfolder).toBe('Задачи');
      expect(dto.taskId).toBe(TASK_1);
      expect(dto.name).toBe('Раскадровка.png');
    });

    it('откатывает загруженный файл в облаке при ошибке сохранения записи в БД', async () => {
      repo.failNextCreateWith = new Error('DB connection lost');
      const file = makeMulterFile();

      await expect(service.uploadFile(PROJECT_1, USER_ID, file, {})).rejects.toThrow(
        'DB connection lost',
      );

      expect(provider.uploadCalls).toHaveLength(1);
      expect(provider.deletedCalls).toEqual([{ fileId: 'drive-file-1', credentials }]);
      expect(repo.store.size).toBe(0);
    });

    it('отклоняет загрузку без файла или с пустым буфером (VALIDATION)', async () => {
      await expect(service.uploadFile(PROJECT_1, USER_ID, undefined, {})).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION,
      });

      const emptyFile = makeMulterFile({ buffer: Buffer.alloc(0), size: 0 });
      await expect(service.uploadFile(PROJECT_1, USER_ID, emptyFile, {})).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION,
      });
    });

    it('отклоняет файл больше storageMaxUploadBytes с кодом FILE_TOO_LARGE', async () => {
      const hugeBuffer = Buffer.alloc(MAX_UPLOAD_BYTES + 1, 1);
      const file = makeMulterFile({ buffer: hugeBuffer, size: hugeBuffer.length });

      await expect(service.uploadFile(PROJECT_1, USER_ID, file, {})).rejects.toThrow(
        ValidationException,
      );
      await expect(service.uploadFile(PROJECT_1, USER_ID, file, {})).rejects.toMatchObject({
        code: ErrorCodes.FILE_TOO_LARGE,
      });
      expect(provider.uploadCalls).toHaveLength(0);
    });

    it('проверяет принадлежность taskId и inboxItemId проекту перед загрузкой', async () => {
      const file = makeMulterFile();

      await expect(
        service.uploadFile(PROJECT_1, USER_ID, file, { taskId: TASK_OTHER_PROJECT }),
      ).rejects.toMatchObject({ code: ErrorCodes.TASK_NOT_FOUND });

      await expect(
        service.uploadFile(PROJECT_1, USER_ID, file, { inboxItemId: INBOX_OTHER_PROJECT }),
      ).rejects.toMatchObject({ code: ErrorCodes.INBOX_ITEM_NOT_FOUND });

      expect(provider.uploadCalls).toHaveLength(0);
    });
  });

  describe('createExternalLink', () => {
    it('создаёт внешнюю ссылку для http:// и https://', async () => {
      const httpsDto = await service.createExternalLink(PROJECT_1, USER_ID, {
        name: 'Черновой монтаж',
        url: 'https://frame.io/presentations/demo-123',
        taskId: TASK_1,
      });
      const httpDto = await service.createExternalLink(PROJECT_1, USER_ID, {
        name: 'Локальный референс',
        url: 'http://example.com/ref',
        inboxItemId: INBOX_1,
      });

      expect(httpsDto).toMatchObject({
        projectId: PROJECT_1,
        taskId: TASK_1,
        inboxItemId: null,
        provider: StorageProvider.EXTERNAL_LINK,
        mimeType: 'text/uri-list',
        sizeBytes: 0,
        webViewLink: 'https://frame.io/presentations/demo-123',
      });
      expect(httpsDto.providerFileId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      expect(httpDto.webViewLink).toBe('http://example.com/ref');
      expect(httpDto.inboxItemId).toBe(INBOX_1);
    });

    it('блокирует javascript:, data:, file: и некорректные URL кодом INVALID_EXTERNAL_URL', async () => {
      for (const badUrl of [
        'javascript:alert(1)',
        'JAVASCRIPT:void(0)',
        'data:text/html,<script>alert(1)</script>',
        'file:///etc/passwd',
        'ftp://files.example.com/a.mov',
        'not a valid url',
      ]) {
        await expect(
          service.createExternalLink(PROJECT_1, USER_ID, { name: 'Bad', url: badUrl }),
        ).rejects.toMatchObject({ code: ErrorCodes.INVALID_EXTERNAL_URL });
      }
      expect(repo.store.size).toBe(0);
    });

    it('отклоняет чужие taskId и inboxItemId при создании внешней ссылки', async () => {
      await expect(
        service.createExternalLink(PROJECT_1, USER_ID, {
          name: 'Ref',
          url: 'https://example.com',
          taskId: TASK_OTHER_PROJECT,
        }),
      ).rejects.toMatchObject({ code: ErrorCodes.TASK_NOT_FOUND });

      await expect(
        service.createExternalLink(PROJECT_1, USER_ID, {
          name: 'Ref',
          url: 'https://example.com',
          inboxItemId: INBOX_OTHER_PROJECT,
        }),
      ).rejects.toMatchObject({ code: ErrorCodes.INBOX_ITEM_NOT_FOUND });
    });
  });

  describe('list', () => {
    it('возвращает вложения проекта с фильтрацией по taskId и inboxItemId', async () => {
      const a1 = await service.uploadFile(PROJECT_1, USER_ID, makeMulterFile(), { taskId: TASK_1 });
      const a2 = await service.createExternalLink(PROJECT_1, USER_ID, {
        name: 'Ссылка материала',
        url: 'https://example.com/material',
        inboxItemId: INBOX_1,
      });

      const all = await service.list(PROJECT_1, {});
      expect(all.map((item) => item.id)).toEqual([a2.id, a1.id]);

      const byTask = await service.list(PROJECT_1, { taskId: TASK_1 });
      expect(byTask.map((item) => item.id)).toEqual([a1.id]);

      const byInbox = await service.list(PROJECT_1, { inboxItemId: INBOX_1 });
      expect(byInbox.map((item) => item.id)).toEqual([a2.id]);
    });
  });

  describe('remove', () => {
    it('удаляет запись из БД и очищает файл в облачном хранилище', async () => {
      const created = await service.uploadFile(PROJECT_1, USER_ID, makeMulterFile(), {});

      await service.remove(PROJECT_1, created.id);

      expect(repo.store.has(created.id)).toBe(false);
      expect(provider.deletedCalls).toEqual([{ fileId: created.providerFileId, credentials }]);
    });

    it('не обращается к облачному провайдеру при удалении EXTERNAL_LINK', async () => {
      const link = await service.createExternalLink(PROJECT_1, USER_ID, {
        name: 'Frame.io',
        url: 'https://frame.io/a',
      });

      await service.remove(PROJECT_1, link.id);

      expect(repo.store.has(link.id)).toBe(false);
      expect(storageService.resolveProviderForStudio).not.toHaveBeenCalled();
      expect(provider.deletedCalls).toHaveLength(0);
    });

    it('не блокирует удаление записи из БД при недоступности облака и логирует ошибку', async () => {
      const created = await service.uploadFile(PROJECT_1, USER_ID, makeMulterFile(), {});
      provider.failDeleteWith = new Error('Google Drive 503');

      const loggedErrors: string[] = [];
      AppLogger.getInstance().setSink((line, level) => {
        if (level === 'ERROR') loggedErrors.push(line);
      });

      await expect(service.remove(PROJECT_1, created.id)).resolves.toBeUndefined();

      expect(repo.store.has(created.id)).toBe(false);
      expect(loggedErrors.length).toBeGreaterThan(0);
      expect(loggedErrors[0]).toContain('Google Drive 503');
    });

    it('бросает ATTACHMENT_NOT_FOUND, если вложение не существует или относится к другому проекту', async () => {
      const created = await service.uploadFile(PROJECT_1, USER_ID, makeMulterFile(), {});

      await expect(service.remove(PROJECT_2, created.id)).rejects.toThrow(NotFoundException);
      await expect(service.remove(PROJECT_2, created.id)).rejects.toMatchObject({
        code: ErrorCodes.ATTACHMENT_NOT_FOUND,
      });
    });
  });

  describe('initResumableUpload', () => {
    it('открывает resumable-сессию без relativePath и передаёт безопасный clientOrigin', async () => {
      const session = await service.initResumableUpload(
        PROJECT_1,
        USER_ID,
        {
          fileName: 'Черновой_монтаж.mov',
          mimeType: 'video/quicktime',
          sizeBytes: 2 * 1024 * 1024,
          inboxItemId: INBOX_1,
        },
        'https://studio.example.com',
      );

      expect(provider.ensureFolderCalls).toHaveLength(1);
      expect(provider.ensureFolderCalls[0]).toMatchObject({
        studioId: STUDIO_ID,
        projectId: PROJECT_1,
        subfolder: 'Материалы',
      });
      expect(provider.ensureFolderCalls[0]?.subfolderSegments).toBeUndefined();

      expect(provider.initResumableCalls).toHaveLength(1);
      expect(provider.initResumableCalls[0]).toMatchObject({
        folderId: 'folder-Материалы',
        fileName: 'Черновой_монтаж.mov',
        mimeType: 'video/quicktime',
        sizeBytes: 2 * 1024 * 1024,
        clientOrigin: 'https://studio.example.com',
        credentials,
      });

      expect(session).toMatchObject({
        provider: StorageProvider.GOOGLE_DRIVE,
        uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadId=session-1',
        directToProvider: true,
        chunkSizeBytes: 8 * 1024 * 1024,
        folderWebViewLink: null,
      });
      expect(session.sessionId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      expect(Date.parse(session.expiresAt)).toBeGreaterThan(Date.now());
    });

    it('подставляет frontendOrigin из конфига, если заголовок Origin отсутствует или не http(s)', async () => {
      await service.initResumableUpload(
        PROJECT_1,
        USER_ID,
        { fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 1024 },
        'javascript:alert(1)',
      );

      expect(provider.initResumableCalls[0]?.clientOrigin).toBe('http://localhost:3000');
    });

    it('создаёт вложенные папки по relativePath, сохраняет folderWebViewLink корневой папки и нормализует обратные слэши', async () => {
      const session = await service.initResumableUpload(PROJECT_1, USER_ID, {
        fileName: 'A001.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 5 * 1024 * 1024,
        taskId: TASK_1,
        relativePath: 'День 1\\Камера A\\A001.mp4',
      });

      expect(provider.ensureFolderCalls).toHaveLength(2);
      expect(provider.ensureFolderCalls[0]).toMatchObject({
        subfolder: 'Задачи',
        subfolderSegments: ['День 1'],
      });
      expect(provider.ensureFolderCalls[1]).toMatchObject({
        subfolder: 'Задачи',
        subfolderSegments: ['День 1', 'Камера A'],
      });

      expect(provider.initResumableCalls[0]?.folderId).toBe('folder-Задачи/День 1/Камера A');
      expect(session.folderWebViewLink).toBe(
        `https://drive.google.com/drive/folders/${encodeURIComponent('folder-Задачи/День 1')}`,
      );
    });

    it('делает один вызов ensureProjectFolder для одноуровневой папки в relativePath', async () => {
      const session = await service.initResumableUpload(PROJECT_1, USER_ID, {
        fileName: 'A001.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 4096,
        relativePath: 'Исходники/A001.mp4',
      });

      expect(provider.ensureFolderCalls).toHaveLength(1);
      expect(provider.ensureFolderCalls[0]).toMatchObject({
        subfolder: 'Материалы',
        subfolderSegments: ['Исходники'],
      });
      expect(session.folderWebViewLink).toBe(
        `https://drive.google.com/drive/folders/${encodeURIComponent('folder-Материалы/Исходники')}`,
      );
    });

    it('отклоняет файл больше storageMaxResumableUploadBytes с кодом FILE_TOO_LARGE', async () => {
      await expect(
        service.initResumableUpload(PROJECT_1, USER_ID, {
          fileName: 'huge.mov',
          mimeType: 'video/quicktime',
          sizeBytes: MAX_RESUMABLE_UPLOAD_BYTES + 1,
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.FILE_TOO_LARGE,
      });
      expect(provider.initResumableCalls).toHaveLength(0);
    });

    it('блокирует path traversal, управляющие символы и чрезмерную глубину в relativePath', async () => {
      const invalidPaths = [
        '../secret.mp4',
        'День 1/../Камера/A001.mp4',
        'День 1/./A001.mp4',
        'День 1\0/A001.mp4',
        'День 1\n/A001.mp4',
        'a/b/c/d/e/f/g/h/i/j/file.mp4',
        `${'a'.repeat(501)}/file.mp4`,
      ];

      for (const badPath of invalidPaths) {
        await expect(
          service.initResumableUpload(PROJECT_1, USER_ID, {
            fileName: 'A001.mp4',
            mimeType: 'video/mp4',
            sizeBytes: 1000,
            relativePath: badPath,
          }),
        ).rejects.toMatchObject({ code: ErrorCodes.VALIDATION });
      }
      expect(provider.ensureFolderCalls).toHaveLength(0);
      expect(provider.initResumableCalls).toHaveLength(0);
    });

    it('проверяет принадлежность taskId и inboxItemId проекту', async () => {
      await expect(
        service.initResumableUpload(PROJECT_1, USER_ID, {
          fileName: 'a.mp4',
          mimeType: 'video/mp4',
          sizeBytes: 100,
          taskId: TASK_OTHER_PROJECT,
        }),
      ).rejects.toMatchObject({ code: ErrorCodes.TASK_NOT_FOUND });

      await expect(
        service.initResumableUpload(PROJECT_1, USER_ID, {
          fileName: 'a.mp4',
          mimeType: 'video/mp4',
          sizeBytes: 100,
          inboxItemId: INBOX_OTHER_PROJECT,
        }),
      ).rejects.toMatchObject({ code: ErrorCodes.INBOX_ITEM_NOT_FOUND });
    });
  });

  describe('completeResumableUpload', () => {
    it('верифицирует файл, сохраняет вложение с relativePath и folderWebViewLink и делает сессию одноразовой', async () => {
      const session = await service.initResumableUpload(PROJECT_1, USER_ID, {
        fileName: 'A001.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 4096,
        inboxItemId: INBOX_1,
        relativePath: 'День 1/Камера A/A001.mp4',
      });

      const attachment = await service.completeResumableUpload(
        PROJECT_1,
        USER_ID,
        session.sessionId,
        { providerFileId: 'drive-uploaded-42' },
      );

      expect(provider.verifyResumableCalls).toHaveLength(1);
      expect(provider.verifyResumableCalls[0]).toMatchObject({
        expectedFolderId: 'folder-Материалы/День 1/Камера A',
        expectedSizeBytes: 4096,
        fileName: 'A001.mp4',
        mimeType: 'video/mp4',
        providerFileId: 'drive-uploaded-42',
        providerSessionId: 'provider-session-1',
        credentials,
      });

      expect(attachment).toMatchObject({
        projectId: PROJECT_1,
        taskId: null,
        inboxItemId: INBOX_1,
        provider: StorageProvider.GOOGLE_DRIVE,
        providerFileId: 'drive-uploaded-42',
        name: 'A001.mp4',
        relativePath: 'День 1/Камера A/A001.mp4',
        folderWebViewLink: session.folderWebViewLink,
        mimeType: 'video/mp4',
        sizeBytes: 4096,
        webViewLink: 'https://drive.google.com/file/d/drive-uploaded-42/view',
        uploadedBy: { id: USER_ID, name: 'Аня' },
      });

      // Повторное завершение той же сессии невозможно (single-use)
      await expect(
        service.completeResumableUpload(PROJECT_1, USER_ID, session.sessionId, {
          providerFileId: 'drive-uploaded-42',
        }),
      ).rejects.toMatchObject({ code: ErrorCodes.UPLOAD_SESSION_NOT_FOUND });
    });

    it('отклоняет попытку завершить чужую сессию (IDOR по userId или projectId) без её удаления', async () => {
      const session = await service.initResumableUpload(PROJECT_1, USER_ID, {
        fileName: 'secret.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 2048,
      });

      await expect(
        service.completeResumableUpload(PROJECT_1, OTHER_USER_ID, session.sessionId, {}),
      ).rejects.toMatchObject({ code: ErrorCodes.UPLOAD_SESSION_NOT_FOUND });

      await expect(
        service.completeResumableUpload(PROJECT_2, USER_ID, session.sessionId, {}),
      ).rejects.toMatchObject({ code: ErrorCodes.UPLOAD_SESSION_NOT_FOUND });

      // Оригинальный владелец всё ещё может завершить свою сессию
      const attachment = await service.completeResumableUpload(
        PROJECT_1,
        USER_ID,
        session.sessionId,
        { providerFileId: 'owner-file-1' },
      );
      expect(attachment.providerFileId).toBe('owner-file-1');
    });

    it('отклоняет истёкшую сессию с кодом UPLOAD_SESSION_EXPIRED', async () => {
      const baseNow = NOW.getTime();
      const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(baseNow);
      try {
        const session = await service.initResumableUpload(PROJECT_1, USER_ID, {
          fileName: 'old.mp4',
          mimeType: 'video/mp4',
          sizeBytes: 1024,
        });

        dateSpy.mockReturnValue(baseNow + 2 * 60 * 60 * 1000 + 1000);

        await expect(
          service.completeResumableUpload(PROJECT_1, USER_ID, session.sessionId, {}),
        ).rejects.toMatchObject({ code: ErrorCodes.UPLOAD_SESSION_EXPIRED });
      } finally {
        dateSpy.mockRestore();
      }
    });

    it('откатывает загруженный файл у провайдера при ошибке сохранения записи в БД', async () => {
      const session = await service.initResumableUpload(PROJECT_1, USER_ID, {
        fileName: 'rollback.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 2048,
      });
      repo.failNextCreateWith = new Error('DB write failed');

      await expect(
        service.completeResumableUpload(PROJECT_1, USER_ID, session.sessionId, {
          providerFileId: 'drive-rollback-1',
        }),
      ).rejects.toThrow('DB write failed');

      expect(provider.deletedCalls).toEqual([{ fileId: 'drive-rollback-1', credentials }]);
      expect(repo.store.size).toBe(0);
    });

    it('отклоняет подмену providerFileId уже существующего вложения (ConflictException) и НЕ удаляет чужой файл', async () => {
      await repo.create({
        projectId: PROJECT_2,
        provider: StorageProvider.GOOGLE_DRIVE,
        providerFileId: 'existing-victim-file-1',
        name: 'victim.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 100n,
        webViewLink: 'https://drive.google.com/file/d/existing-victim-file-1/view',
        uploadedById: OTHER_USER_ID,
      });

      const session = await service.initResumableUpload(PROJECT_1, USER_ID, {
        fileName: 'hijack.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 100,
      });

      await expect(
        service.completeResumableUpload(PROJECT_1, USER_ID, session.sessionId, {
          providerFileId: 'existing-victim-file-1',
        }),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(provider.verifyResumableCalls).toHaveLength(0);
      expect(provider.deletedCalls).toHaveLength(0);
      expect(provider.abortResumableCalls).toHaveLength(1);
    });

    it('отменяет сессию у провайдера при ошибке verifyResumableUpload и при истечении TTL', async () => {
      const s1 = await service.initResumableUpload(PROJECT_1, USER_ID, {
        fileName: 'bad-size.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 512,
      });
      provider.failVerifyWith = new ValidationException('Неверный размер', null, ErrorCodes.VALIDATION);

      await expect(
        service.completeResumableUpload(PROJECT_1, USER_ID, s1.sessionId, {
          providerFileId: 'drive-bad-1',
        }),
      ).rejects.toBeInstanceOf(ValidationException);
      expect(provider.abortResumableCalls).toHaveLength(1);
      provider.failVerifyWith = null;

      const baseNow = NOW.getTime();
      const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(baseNow);
      try {
        const s2 = await service.initResumableUpload(PROJECT_1, USER_ID, {
          fileName: 'expired-abort.mp4',
          mimeType: 'video/mp4',
          sizeBytes: 512,
        });
        dateSpy.mockReturnValue(baseNow + 2 * 60 * 60 * 1000 + 5000);

        await expect(
          service.completeResumableUpload(PROJECT_1, USER_ID, s2.sessionId, {}),
        ).rejects.toMatchObject({ code: ErrorCodes.UPLOAD_SESSION_EXPIRED });
        expect(provider.abortResumableCalls).toHaveLength(2);
      } finally {
        dateSpy.mockRestore();
      }
    });
  });

  describe('лимиты resumable-сессий, отзыв прав и отключение хранилища', () => {
    it('ограничивает число активных сессий на пользователя (20) и глобально (200)', async () => {
      for (let i = 0; i < 20; i += 1) {
        await service.initResumableUpload(PROJECT_1, USER_ID, {
          fileName: `f-${i}.mp4`,
          mimeType: 'video/mp4',
          sizeBytes: 100,
        });
      }

      await expect(
        service.initResumableUpload(PROJECT_1, USER_ID, {
          fileName: 'overflow.mp4',
          mimeType: 'video/mp4',
          sizeBytes: 100,
        }),
      ).rejects.toBeInstanceOf(ValidationException);

      // Доводим до 200 сессий другими пользователями (9 * 20 = 180 + 20 = 200)
      for (let u = 0; u < 9; u += 1) {
        const uid = `user-${u}`;
        for (let i = 0; i < 20; i += 1) {
          await service.initResumableUpload(PROJECT_1, uid, {
            fileName: `g-${u}-${i}.mp4`,
            mimeType: 'video/mp4',
            sizeBytes: 100,
          });
        }
      }

      await expect(
        service.initResumableUpload(PROJECT_1, 'fresh-user', {
          fileName: 'global-overflow.mp4',
          mimeType: 'video/mp4',
          sizeBytes: 100,
        }),
      ).rejects.toBeInstanceOf(ValidationException);
    });

    it('отменяет активные сессии пользователя при событиях member.removed и access.changed в BoardEventBus', async () => {
      const sUser = await service.initResumableUpload(PROJECT_1, USER_ID, {
        fileName: 'mine.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 100,
      });
      const sOther = await service.initResumableUpload(PROJECT_1, OTHER_USER_ID, {
        fileName: 'theirs.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 100,
      });

      await events.notify({
        type: 'member.removed',
        projectId: PROJECT_1,
        actorId: OTHER_USER_ID,
        occurredAt: NOW.toISOString(),
        payload: { userId: USER_ID },
      });

      expect(provider.abortResumableCalls).toHaveLength(1);
      await expect(
        service.completeResumableUpload(PROJECT_1, USER_ID, sUser.sessionId, {}),
      ).rejects.toMatchObject({ code: ErrorCodes.UPLOAD_SESSION_NOT_FOUND });

      // Сессия другого пользователя не затронута, пока не придёт access.changed для него
      await events.notify({
        type: 'access.changed',
        projectId: PROJECT_1,
        actorId: USER_ID,
        occurredAt: NOW.toISOString(),
        payload: { userId: OTHER_USER_ID },
      });

      expect(provider.abortResumableCalls).toHaveLength(2);
      await expect(
        service.completeResumableUpload(PROJECT_1, OTHER_USER_ID, sOther.sessionId, {}),
      ).rejects.toMatchObject({ code: ErrorCodes.UPLOAD_SESSION_NOT_FOUND });
    });

    it('отменяет все активные сессии студии перед отключением или заменой её хранилища', async () => {
      const OTHER_STUDIO_ID = '88888888-8888-4888-8888-888888888888';
      repo.projects.set(PROJECT_2, {
        id: PROJECT_2,
        title: 'Другой проект',
        studioId: OTHER_STUDIO_ID,
        studioName: 'Другая студия',
      });

      const s1 = await service.initResumableUpload(PROJECT_1, USER_ID, {
        fileName: 'studio1.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 100,
      });
      const s2 = await service.initResumableUpload(PROJECT_2, USER_ID, {
        fileName: 'studio2.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 100,
      });

      await storageService.triggerBeforeDisconnect(STUDIO_ID);

      expect(provider.abortResumableCalls).toHaveLength(1);
      await expect(
        service.completeResumableUpload(PROJECT_1, USER_ID, s1.sessionId, {}),
      ).rejects.toMatchObject({ code: ErrorCodes.UPLOAD_SESSION_NOT_FOUND });

      // Сессия другой студии остаётся активной
      const completed = await service.completeResumableUpload(PROJECT_2, USER_ID, s2.sessionId, {
        providerFileId: 'studio2-file-1',
      });
      expect(completed.providerFileId).toBe('studio2-file-1');
    });
  });

  describe('abortResumableUpload и onModuleDestroy', () => {
    it('вызывает abortResumableUpload у провайдера и удаляет сессию', async () => {
      const session = await service.initResumableUpload(PROJECT_1, USER_ID, {
        fileName: 'cancel.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 1024,
      });

      await service.abortResumableUpload(PROJECT_1, USER_ID, session.sessionId);

      expect(provider.abortResumableCalls).toHaveLength(1);
      expect(provider.abortResumableCalls[0]).toMatchObject({
        uploadUrl: session.uploadUrl,
        providerSessionId: 'provider-session-1',
        credentials,
      });

      await expect(
        service.completeResumableUpload(PROJECT_1, USER_ID, session.sessionId, {}),
      ).rejects.toMatchObject({ code: ErrorCodes.UPLOAD_SESSION_NOT_FOUND });
    });

    it('идемпотентна для неизвестной или чужой сессии', async () => {
      const session = await service.initResumableUpload(PROJECT_1, USER_ID, {
        fileName: 'keep.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 1024,
      });

      await expect(
        service.abortResumableUpload(PROJECT_1, USER_ID, '00000000-0000-4000-8000-000000000000'),
      ).resolves.toBeUndefined();
      await expect(
        service.abortResumableUpload(PROJECT_1, OTHER_USER_ID, session.sessionId),
      ).resolves.toBeUndefined();

      expect(provider.abortResumableCalls).toHaveLength(0);
    });

    it('очищает все активные сессии при onModuleDestroy', async () => {
      const session = await service.initResumableUpload(PROJECT_1, USER_ID, {
        fileName: 'cleanup.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 1024,
      });

      service.onModuleDestroy();

      await expect(
        service.completeResumableUpload(PROJECT_1, USER_ID, session.sessionId, {}),
      ).rejects.toMatchObject({ code: ErrorCodes.UPLOAD_SESSION_NOT_FOUND });
    });
  });

  describe('removeFolder()', () => {
    it('удаляет всю папку на Google Диске одним вызовом deleteFile(folderId) и очищает кэш студии', async () => {
      const folderLink = 'https://drive.google.com/drive/folders/drive-folder-abc';
      await repo.create({
        projectId: PROJECT_1,
        inboxItemId: INBOX_1,
        provider: StorageProvider.GOOGLE_DRIVE,
        providerFileId: 'file-1',
        name: 'clip01.mp4',
        relativePath: 'День 1/Камера A/clip01.mp4',
        folderWebViewLink: folderLink,
        mimeType: 'video/mp4',
        sizeBytes: 100n,
        webViewLink: 'https://drive.google.com/file/d/file-1/view',
        uploadedById: USER_ID,
      });
      await repo.create({
        projectId: PROJECT_1,
        inboxItemId: INBOX_1,
        provider: StorageProvider.GOOGLE_DRIVE,
        providerFileId: 'file-2',
        name: 'sound.wav',
        relativePath: 'День 1/Звук/sound.wav',
        folderWebViewLink: folderLink,
        mimeType: 'audio/wav',
        sizeBytes: 50n,
        webViewLink: 'https://drive.google.com/file/d/file-2/view',
        uploadedById: USER_ID,
      });
      const keepStandalone = await repo.create({
        projectId: PROJECT_1,
        inboxItemId: INBOX_1,
        provider: StorageProvider.GOOGLE_DRIVE,
        providerFileId: 'file-keep',
        name: 'standalone.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 20n,
        webViewLink: 'https://drive.google.com/file/d/file-keep/view',
        uploadedById: USER_ID,
      });

      const invalidateSpy = jest.spyOn(provider, 'invalidateStudioCache');

      await service.removeFolder(PROJECT_1, {
        folderName: 'День 1',
        inboxItemId: INBOX_1,
      });

      expect(repo.store.size).toBe(1);
      expect(repo.store.has(keepStandalone.id)).toBe(true);
      expect(provider.deletedCalls).toEqual([{ fileId: 'drive-folder-abc', credentials }]);
      expect(invalidateSpy).toHaveBeenCalledWith(STUDIO_ID);
    });

    it('удаляет файлы поштучно, если на ту же папку Google Диска ссылается другой материал проекта', async () => {
      const sharedFolderLink = 'https://drive.google.com/drive/folders/shared-folder-1';
      await repo.create({
        projectId: PROJECT_1,
        inboxItemId: INBOX_1,
        provider: StorageProvider.GOOGLE_DRIVE,
        providerFileId: 'file-in-inbox',
        name: 'clip01.mp4',
        relativePath: 'День 1/clip01.mp4',
        folderWebViewLink: sharedFolderLink,
        mimeType: 'video/mp4',
        sizeBytes: 100n,
        webViewLink: 'https://drive.google.com/file/d/file-in-inbox/view',
        uploadedById: USER_ID,
      });
      await repo.create({
        projectId: PROJECT_1,
        taskId: TASK_1,
        provider: StorageProvider.GOOGLE_DRIVE,
        providerFileId: 'file-in-task',
        name: 'clip02.mp4',
        relativePath: 'День 1/clip02.mp4',
        folderWebViewLink: sharedFolderLink,
        mimeType: 'video/mp4',
        sizeBytes: 120n,
        webViewLink: 'https://drive.google.com/file/d/file-in-task/view',
        uploadedById: USER_ID,
      });

      await service.removeFolder(PROJECT_1, {
        folderName: 'День 1',
        inboxItemId: INBOX_1,
      });

      expect(provider.deletedCalls).toEqual([{ fileId: 'file-in-inbox', credentials }]);
      expect(repo.store.size).toBe(1);
    });

    it('ограничивает синхронные поштучные удаления в облаке до 100 файлов с конкурентностью <= 4', async () => {
      const sharedFolderLink = 'https://drive.google.com/drive/folders/big-shared-folder';
      for (let i = 0; i < 110; i += 1) {
        await repo.create({
          projectId: PROJECT_1,
          inboxItemId: INBOX_1,
          provider: StorageProvider.GOOGLE_DRIVE,
          providerFileId: `bulk-file-${i}`,
          name: `clip-${i}.mp4`,
          relativePath: `Большая папка/clip-${i}.mp4`,
          folderWebViewLink: sharedFolderLink,
          mimeType: 'video/mp4',
          sizeBytes: 10n,
          webViewLink: `https://drive.google.com/file/d/bulk-file-${i}/view`,
          uploadedById: USER_ID,
        });
      }
      // Другой элемент ссылается на ту же папку Google Диска, поэтому удаление идёт поштучно
      await repo.create({
        projectId: PROJECT_1,
        taskId: TASK_1,
        provider: StorageProvider.GOOGLE_DRIVE,
        providerFileId: 'keep-other-ref',
        name: 'keep.mp4',
        relativePath: 'Большая папка/keep.mp4',
        folderWebViewLink: sharedFolderLink,
        mimeType: 'video/mp4',
        sizeBytes: 10n,
        webViewLink: 'https://drive.google.com/file/d/keep-other-ref/view',
        uploadedById: USER_ID,
      });

      const warnings: string[] = [];
      AppLogger.getInstance().setSink((line, level) => {
        if (level === 'WARN') warnings.push(line);
      });

      await service.removeFolder(PROJECT_1, {
        folderName: 'Большая папка',
        inboxItemId: INBOX_1,
      });

      expect(repo.store.size).toBe(1);
      expect(provider.deletedCalls).toHaveLength(100);
      expect(provider.maxConcurrentDeletes).toBeLessThanOrEqual(4);
      expect(warnings.some((line) => line.includes('110'))).toBe(true);
    });

    it('отклоняет некорректное имя папки и бросает 404, если папка не найдена', async () => {
      await expect(
        service.removeFolder(PROJECT_1, { folderName: '../secret' }),
      ).rejects.toMatchObject({ code: ErrorCodes.VALIDATION });

      await expect(
        service.removeFolder(PROJECT_1, { folderName: 'Несуществующая папка' }),
      ).rejects.toMatchObject({ code: ErrorCodes.ATTACHMENT_NOT_FOUND });
    });
  });
});
