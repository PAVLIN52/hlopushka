import { StorageProvider } from '@hlopushka/shared';

import { ErrorCodes, NotFoundException, ValidationException } from '@/core/exceptions';
import { AppLogger } from '@/core/patterns/singleton';

import { AppConfig } from '@/config/app.config';
import {
  IEnsureProjectFolderInput,
  IStorageCredentials,
  IStorageProvider,
  IUploadedFileResult,
  IUploadFileInput,
} from '@/infrastructure/storage';

import { IResolvedStorageProvider, StorageService } from '@/modules/storage/storage.service';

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

const NOW = new Date('2026-12-15T18:00:00.000Z');
const MAX_UPLOAD_BYTES = 1024;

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
    storageMaxResumableUploadBytes: 10240 * 1024 * 1024,
    googleDrive: null,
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

  public async findProjectWithStudio(projectId: string): Promise<ProjectWithStudio | null> {
    return this.projects.get(projectId) ?? null;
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
  public readonly deletedCalls: Array<{ fileId: string; credentials: IStorageCredentials }> = [];
  public failDeleteWith: Error | null = null;
  private uploadCounter = 0;

  public async ensureProjectFolder(input: IEnsureProjectFolderInput) {
    this.ensureFolderCalls.push(input);
    return {
      folderId: `folder-${input.subfolder ?? 'root'}`,
      name: `${input.studioName}/${input.projectTitle}/${input.subfolder ?? ''}`,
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

  public async deleteFile(providerFileId: string, credentials: IStorageCredentials): Promise<void> {
    this.deletedCalls.push({ fileId: providerFileId, credentials });
    if (this.failDeleteWith) {
      throw this.failDeleteWith;
    }
  }

  public invalidateStudioCache(): void {}
  public dispose(): void {}
}

describe('AttachmentsService', () => {
  let repo: FakeAttachmentsRepository;
  let provider: FakeStorageProvider;
  let storageService: { resolveProviderForStudio: jest.Mock<Promise<IResolvedStorageProvider>, [string]> };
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
    storageService = {
      resolveProviderForStudio: jest.fn(async (_studioId: string) => ({ provider, credentials })),
    };
    service = new AttachmentsService(
      repo as unknown as AttachmentsRepository,
      storageService as unknown as StorageService,
      buildTestConfig(),
    );
  });

  afterEach(() => {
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
});
