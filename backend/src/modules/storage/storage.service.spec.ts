import { Readable } from 'node:stream';

import { StorageProvider, StudioRole } from '@hlopushka/shared';

import {
  AccessDeniedException,
  ErrorCodes,
  NotFoundException,
  ValidationException,
} from '@/core/exceptions';
import { AppLogger } from '@/core/patterns/singleton';

import { AppConfig } from '@/config/app.config';
import {
  GoogleDriveStorageProvider,
  IDevStoredFile,
  IDevStoredFileStream,
  IGoogleOAuthExchangeResult,
  ILocalDevChunkResult,
  LocalDevStorageProvider,
  TokenCipher,
} from '@/infrastructure/storage';

import { StudiosService } from '@/modules/studios/studios.service';

import {
  StorageRepository,
  StudioStorageConnectionRecord,
  UpsertStudioStorageConnectionData,
} from './storage.repository';
import { StorageService } from './storage.service';

const STUDIO_ID = '11111111-1111-4111-8111-111111111111';
const HEAD_USER_ID = '22222222-2222-4222-8222-222222222222';
const MEMBER_USER_ID = '33333333-3333-4333-8333-333333333333';
const FILE_ID = '44444444-4444-4444-8444-444444444444';

function createConfig(withGoogleDrive = true): AppConfig {
  return {
    port: 4000,
    databaseUrl: 'postgresql://localhost:5432/hlopushka',
    jwtAccessSecret: 'a'.repeat(32),
    jwtRefreshSecret: 'b'.repeat(32),
    encryptionKey: 'test-encryption-key-0123456789abcdef',
    frontendOrigin: 'http://localhost:3000',
    publicApiUrl: 'http://localhost:4000/api',
    storageMaxUploadBytes: 50 * 1024 * 1024,
    storageMaxResumableUploadBytes: 10240 * 1024 * 1024,
    googleDrive: withGoogleDrive
      ? {
          clientId: 'google-client-id',
          clientSecret: 'google-client-secret',
          redirectUri: 'http://localhost:4000/api/storage/google/callback',
        }
      : null,
    smtp: null,
    telegram: null,
    gemini: null,
    geminiBaseUrl: 'https://generativelanguage.googleapis.com',
    geminiAllowServerFallback: false,
    isProduction: false,
  };
}

class FakeStorageRepository {
  public readonly connections = new Map<string, StudioStorageConnectionRecord>();
  public readonly devFileAccess = new Set<string>();
  public deleteCalls: string[] = [];
  public headChecker: ((studioId: string, userId: string) => boolean) | null = null;
  public onBeforeDelete: ((studioId: string) => void) | null = null;
  public onBeforeUpsert: ((studioId: string) => void) | null = null;

  public async findByStudioId(studioId: string): Promise<StudioStorageConnectionRecord | null> {
    return this.connections.get(studioId) ?? null;
  }

  public async upsertConnection(
    data: UpsertStudioStorageConnectionData,
  ): Promise<StudioStorageConnectionRecord> {
    this.onBeforeUpsert?.(data.studioId);
    const now = new Date('2026-12-15T12:00:00.000Z');
    const existing = this.connections.get(data.studioId);
    const record: StudioStorageConnectionRecord = {
      id: existing?.id ?? 'conn-1',
      studioId: data.studioId,
      provider: data.provider,
      encryptedRefreshToken: data.encryptedRefreshToken,
      accountEmail: data.accountEmail,
      rootFolderId: data.rootFolderId,
      rootFolderName: data.rootFolderName,
      connectedById: data.connectedById,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.connections.set(data.studioId, record);
    return record;
  }

  public async upsertConnectionIfHead(
    data: UpsertStudioStorageConnectionData,
  ): Promise<StudioStorageConnectionRecord | null> {
    if (this.headChecker && !this.headChecker(data.studioId, data.connectedById)) {
      return null;
    }
    return this.upsertConnection(data);
  }

  public async deleteByStudioId(studioId: string): Promise<boolean> {
    this.onBeforeDelete?.(studioId);
    this.deleteCalls.push(studioId);
    return this.connections.delete(studioId);
  }

  public async findDevFileAccess(providerFileId: string, userId: string): Promise<boolean> {
    return this.devFileAccess.has(`${providerFileId}:${userId}`);
  }
}

class FakeStudiosService {
  public readonly roles = new Map<string, StudioRole>();

  public setRole(studioId: string, userId: string, role: StudioRole): void {
    this.roles.set(`${studioId}:${userId}`, role);
  }

  public async findRole(studioId: string, userId: string): Promise<StudioRole | null> {
    return this.roles.get(`${studioId}:${userId}`) ?? null;
  }
}

class FakeGoogleDriveProvider {
  public readonly provider = StorageProvider.GOOGLE_DRIVE;
  public configured = true;
  public invalidatedStudios: string[] = [];
  public exchangeCalls: string[] = [];
  public onExchange: (() => void) | null = null;
  public exchangeResult: IGoogleOAuthExchangeResult = {
    refreshToken: 'plain-google-refresh-token',
    accountEmail: 'studio@gmail.com',
    rootFolderId: 'drive-root-1',
    rootFolderName: 'Хлопушка',
  };

  public isConfigured(): boolean {
    return this.configured;
  }

  public buildAuthUrl(state: string): string {
    return `https://accounts.google.com/o/oauth2/v2/auth?state=${encodeURIComponent(state)}`;
  }

  public async exchangeAuthCode(code: string): Promise<IGoogleOAuthExchangeResult> {
    this.exchangeCalls.push(code);
    this.onExchange?.();
    return this.exchangeResult;
  }

  public invalidateStudioCache(studioId: string): void {
    this.invalidatedStudios.push(studioId);
  }
}

class FakeLocalDevProvider {
  public readonly provider = StorageProvider.LOCAL_DEV;
  public invalidatedStudios: string[] = [];
  public readonly files = new Map<string, IDevStoredFile>();
  public readCalls: string[] = [];
  public readStreamCalls: string[] = [];
  public chunkCalls: Array<{
    providerSessionId: string;
    source: Readable | Buffer;
    contentRange?: string;
  }> = [];
  public nextChunkResult: ILocalDevChunkResult = {
    completed: false,
    receivedBytes: 5,
    totalBytes: 10,
  };

  public invalidateStudioCache(studioId: string): void {
    this.invalidatedStudios.push(studioId);
  }

  public async readDevFile(fileId: string): Promise<IDevStoredFile> {
    this.readCalls.push(fileId);
    const file = this.files.get(fileId);
    if (!file) {
      throw new NotFoundException('Файл не найден', fileId, ErrorCodes.ATTACHMENT_NOT_FOUND);
    }
    return file;
  }

  public async readDevFileStream(fileId: string): Promise<IDevStoredFileStream | null> {
    this.readStreamCalls.push(fileId);
    const file = this.files.get(fileId);
    if (!file) {
      return null;
    }
    return {
      stream: Readable.from([file.buffer]),
      fileName: file.fileName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
    };
  }

  public async writeResumableChunk(
    providerSessionId: string,
    source: Readable | Buffer,
    contentRange?: string,
  ): Promise<ILocalDevChunkResult> {
    this.chunkCalls.push({ providerSessionId, source, contentRange });
    return this.nextChunkResult;
  }
}

describe('StorageService — подключение Google Диска, резолвер провайдера и dev-файлы', () => {
  let config: AppConfig;
  let repo: FakeStorageRepository;
  let cipher: TokenCipher;
  let googleDrive: FakeGoogleDriveProvider;
  let localDev: FakeLocalDevProvider;
  let studios: FakeStudiosService;
  let service: StorageService;

  beforeEach(() => {
    config = createConfig(true);
    repo = new FakeStorageRepository();
    cipher = new TokenCipher(config);
    googleDrive = new FakeGoogleDriveProvider();
    localDev = new FakeLocalDevProvider();
    studios = new FakeStudiosService();
    studios.setRole(STUDIO_ID, HEAD_USER_ID, StudioRole.HEAD);
    studios.setRole(STUDIO_ID, MEMBER_USER_ID, StudioRole.MEMBER);
    repo.headChecker = (studioId, userId) =>
      studios.roles.get(`${studioId}:${userId}`) === StudioRole.HEAD;

    service = new StorageService(
      repo as unknown as StorageRepository,
      cipher,
      googleDrive as unknown as GoogleDriveStorageProvider,
      localDev as unknown as LocalDevStorageProvider,
      studios as unknown as StudiosService,
      config,
    );
  });

  afterEach(() => {
    AppLogger.getInstance().setSink(null);
  });

  describe('getStatus', () => {
    it('возвращает статус без подключения (LOCAL_DEV), если записи в БД нет', async () => {
      googleDrive.configured = false;

      const status = await service.getStatus(STUDIO_ID);

      expect(status).toEqual({
        connected: false,
        provider: StorageProvider.LOCAL_DEV,
        accountEmail: null,
        rootFolderName: null,
        oauthConfigured: false,
        connectedAt: null,
      });
    });

    it('возвращает статус подключённого Google Диска без утечки токена', async () => {
      const createdAt = new Date('2026-12-15T10:30:00.000Z');
      repo.connections.set(STUDIO_ID, {
        id: 'conn-1',
        studioId: STUDIO_ID,
        provider: StorageProvider.GOOGLE_DRIVE,
        encryptedRefreshToken: cipher.encrypt('secret-refresh'),
        accountEmail: 'producer@studio.ru',
        rootFolderId: 'root-123',
        rootFolderName: 'Хлопушка',
        connectedById: HEAD_USER_ID,
        createdAt,
        updatedAt: createdAt,
      });

      const status = await service.getStatus(STUDIO_ID);

      expect(status).toEqual({
        connected: true,
        provider: StorageProvider.GOOGLE_DRIVE,
        accountEmail: 'producer@studio.ru',
        rootFolderName: 'Хлопушка',
        oauthConfigured: true,
        connectedAt: createdAt.toISOString(),
      });
      expect('encryptedRefreshToken' in status).toBe(false);
    });
  });

  describe('getGoogleAuthUrl', () => {
    it('кидает ValidationException STORAGE_NOT_CONNECTED, если Google OAuth2 не настроен', () => {
      googleDrive.configured = false;

      try {
        service.getGoogleAuthUrl(STUDIO_ID, HEAD_USER_ID);
        fail('Ожидалось исключение ValidationException');
      } catch (error) {
        expect(error).toBeInstanceOf(ValidationException);
        expect(error).toMatchObject({ code: ErrorCodes.STORAGE_NOT_CONNECTED });
      }
    });

    it('подписывает state с studioId, userId и nonce и возвращает authUrl', () => {
      const flow = service.createGoogleAuthFlow(STUDIO_ID, HEAD_USER_ID);
      const parsedUrl = new URL(flow.authUrl);
      const state = parsedUrl.searchParams.get('state');

      expect(flow.nonce).toMatch(/^[0-9a-f]{32}$/);
      expect(state).toBeTruthy();
      expect(cipher.verifyState(state as string, { expectedNonce: flow.nonce })).toEqual({
        studioId: STUDIO_ID,
        userId: HEAD_USER_ID,
        nonce: flow.nonce,
      });

      const dto = service.getGoogleAuthUrl(STUDIO_ID, HEAD_USER_ID);
      expect(new URL(dto.authUrl).searchParams.get('state')).toBeTruthy();
    });
  });

  describe('handleGoogleCallback', () => {
    it('проверяет nonce и роль HEAD, шифрует refresh_token с AAD, сохраняет подключение и сбрасывает кэш', async () => {
      const flow = service.createGoogleAuthFlow(STUDIO_ID, HEAD_USER_ID);
      const state = new URL(flow.authUrl).searchParams.get('state') as string;

      const redirectUrl = await service.handleGoogleCallback('oauth-code-123', state, flow.nonce);

      expect(redirectUrl).toBe(
        `http://localhost:3000/studios/${STUDIO_ID}/integrations?google=connected`,
      );
      expect(googleDrive.exchangeCalls).toEqual(['oauth-code-123']);
      expect(googleDrive.invalidatedStudios).toEqual([STUDIO_ID]);

      const saved = repo.connections.get(STUDIO_ID);
      expect(saved).toBeDefined();
      expect(saved?.provider).toBe(StorageProvider.GOOGLE_DRIVE);
      expect(saved?.accountEmail).toBe('studio@gmail.com');
      expect(saved?.rootFolderId).toBe('drive-root-1');
      expect(saved?.rootFolderName).toBe('Хлопушка');
      expect(saved?.connectedById).toBe(HEAD_USER_ID);
      expect(saved?.encryptedRefreshToken).toBeTruthy();
      expect(saved?.encryptedRefreshToken).toMatch(/^v2:/);
      expect(saved?.encryptedRefreshToken).not.toContain('plain-google-refresh-token');
      expect(
        cipher.decrypt(saved?.encryptedRefreshToken as string, `studio-storage:${STUDIO_ID}`),
      ).toBe('plain-google-refresh-token');
      expect(() =>
        cipher.decrypt(saved?.encryptedRefreshToken as string, 'studio-storage:other-studio'),
      ).toThrow(ValidationException);
    });

    it('отклоняет callback без cookie-nonce или с несовпадающим nonce', async () => {
      const flow = service.createGoogleAuthFlow(STUDIO_ID, HEAD_USER_ID);
      const state = new URL(flow.authUrl).searchParams.get('state') as string;

      await expect(service.handleGoogleCallback('oauth-code-123', state)).rejects.toBeInstanceOf(
        ValidationException,
      );
      await expect(
        service.handleGoogleCallback('oauth-code-123', state, 'wrong-nonce'),
      ).rejects.toBeInstanceOf(ValidationException);
      expect(googleDrive.exchangeCalls).toHaveLength(0);
    });

    it('делает OAuth state одноразовым (защита от replay)', async () => {
      const flow = service.createGoogleAuthFlow(STUDIO_ID, HEAD_USER_ID);
      const state = new URL(flow.authUrl).searchParams.get('state') as string;

      await service.handleGoogleCallback('oauth-code-123', state, flow.nonce);

      await expect(
        service.handleGoogleCallback('oauth-code-123', state, flow.nonce),
      ).rejects.toBeInstanceOf(ValidationException);
      expect(googleDrive.exchangeCalls).toHaveLength(1);
    });

    it('отклоняет callback, если пользователь больше не HEAD студии (ROLE_FORBIDDEN)', async () => {
      const nonce = '0123456789abcdef0123456789abcdef';
      const state = cipher.signState({ studioId: STUDIO_ID, userId: MEMBER_USER_ID, nonce });

      const act = service.handleGoogleCallback('oauth-code-123', state, nonce);

      await expect(act).rejects.toBeInstanceOf(AccessDeniedException);
      await expect(act).rejects.toMatchObject({ code: ErrorCodes.ROLE_FORBIDDEN });
      expect(googleDrive.exchangeCalls).toHaveLength(0);
      expect(repo.connections.size).toBe(0);
    });

    it('защищает от TOCTOU: отклоняет запись, если пользователя понизили во время exchangeAuthCode', async () => {
      const flow = service.createGoogleAuthFlow(STUDIO_ID, HEAD_USER_ID);
      const state = new URL(flow.authUrl).searchParams.get('state') as string;
      googleDrive.onExchange = () => {
        studios.setRole(STUDIO_ID, HEAD_USER_ID, StudioRole.MEMBER);
      };

      const act = service.handleGoogleCallback('oauth-code-123', state, flow.nonce);

      await expect(act).rejects.toBeInstanceOf(AccessDeniedException);
      await expect(act).rejects.toMatchObject({ code: ErrorCodes.ROLE_FORBIDDEN });
      expect(repo.connections.size).toBe(0);
    });

    it('вызывает beforeDisconnect-слушатели перед заменой существующего подключения', async () => {
      const order: string[] = [];
      service.registerBeforeDisconnectListener(async (id) => {
        order.push(`listener:${id}`);
      });
      repo.onBeforeUpsert = (id) => {
        order.push(`upsert:${id}`);
      };

      const flow = service.createGoogleAuthFlow(STUDIO_ID, HEAD_USER_ID);
      const state = new URL(flow.authUrl).searchParams.get('state') as string;
      await service.handleGoogleCallback('oauth-code-123', state, flow.nonce);

      expect(order).toEqual([`listener:${STUDIO_ID}`, `upsert:${STUDIO_ID}`]);
    });

    it('отклоняет callback с подделанным state (ValidationException)', async () => {
      const act = service.handleGoogleCallback('oauth-code-123', 'tampered.signature', 'nonce-1');

      await expect(act).rejects.toBeInstanceOf(ValidationException);
      expect(googleDrive.exchangeCalls).toHaveLength(0);
    });

    it('отклоняет callback без code (ValidationException)', async () => {
      const flow = service.createGoogleAuthFlow(STUDIO_ID, HEAD_USER_ID);
      const state = new URL(flow.authUrl).searchParams.get('state') as string;

      const act = service.handleGoogleCallback('', state, flow.nonce);

      await expect(act).rejects.toBeInstanceOf(ValidationException);
      expect(googleDrive.exchangeCalls).toHaveLength(0);
    });
  });

  describe('disconnect', () => {
    it('вызывает beforeDisconnect-слушатели до удаления записи из БД и инвалидирует кэш', async () => {
      const order: string[] = [];
      const unsubscribe = service.registerBeforeDisconnectListener(async (id) => {
        order.push(`listener:${id}`);
      });
      repo.onBeforeDelete = (id) => {
        order.push(`delete:${id}`);
      };

      repo.connections.set(STUDIO_ID, {
        id: 'conn-1',
        studioId: STUDIO_ID,
        provider: StorageProvider.GOOGLE_DRIVE,
        encryptedRefreshToken: cipher.encrypt('secret-refresh', `studio-storage:${STUDIO_ID}`),
        accountEmail: 'studio@gmail.com',
        rootFolderId: 'root-1',
        rootFolderName: 'Хлопушка',
        connectedById: HEAD_USER_ID,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await service.disconnect(STUDIO_ID);

      expect(order).toEqual([`listener:${STUDIO_ID}`, `delete:${STUDIO_ID}`]);
      expect(repo.deleteCalls).toEqual([STUDIO_ID]);
      expect(repo.connections.has(STUDIO_ID)).toBe(false);
      expect(googleDrive.invalidatedStudios).toEqual([STUDIO_ID]);
      expect(localDev.invalidatedStudios).toEqual([STUDIO_ID]);

      unsubscribe();
      order.length = 0;
      await service.disconnect(STUDIO_ID);
      expect(order).toEqual([`delete:${STUDIO_ID}`]);
    });

    it('не блокирует disconnect при ошибке в beforeDisconnect-слушателе', async () => {
      const warnings: string[] = [];
      AppLogger.getInstance().setSink((line, level) => {
        if (level === 'WARN') warnings.push(line);
      });
      service.registerBeforeDisconnectListener(async () => {
        throw new Error('Abort network error');
      });

      await expect(service.disconnect(STUDIO_ID)).resolves.toBeUndefined();
      expect(repo.deleteCalls).toEqual([STUDIO_ID]);
      expect(warnings.some((line) => line.includes('Abort network error'))).toBe(true);
    });
  });

  describe('resolveProviderForStudio', () => {
    it('возвращает GoogleDriveStorageProvider с расшифрованным токеном при активном подключении (AAD)', async () => {
      repo.connections.set(STUDIO_ID, {
        id: 'conn-1',
        studioId: STUDIO_ID,
        provider: StorageProvider.GOOGLE_DRIVE,
        encryptedRefreshToken: cipher.encrypt(
          'decrypted-refresh-token',
          `studio-storage:${STUDIO_ID}`,
        ),
        accountEmail: 'studio@gmail.com',
        rootFolderId: 'root-folder-42',
        rootFolderName: 'Хлопушка',
        connectedById: HEAD_USER_ID,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const resolved = await service.resolveProviderForStudio(STUDIO_ID);

      expect(resolved.provider).toBe(googleDrive);
      expect(resolved.credentials).toEqual({
        provider: StorageProvider.GOOGLE_DRIVE,
        refreshToken: 'decrypted-refresh-token',
        rootFolderId: 'root-folder-42',
        rootFolderName: 'Хлопушка',
        accountEmail: 'studio@gmail.com',
      });
    });

    it('отклоняет расшифровку, если зашифрованный токен перенесён из другой студии (AAD mismatch)', async () => {
      repo.connections.set(STUDIO_ID, {
        id: 'conn-1',
        studioId: STUDIO_ID,
        provider: StorageProvider.GOOGLE_DRIVE,
        encryptedRefreshToken: cipher.encrypt(
          'stolen-refresh-token',
          'studio-storage:99999999-9999-4999-8999-999999999999',
        ),
        accountEmail: 'other@gmail.com',
        rootFolderId: 'root-folder-42',
        rootFolderName: 'Хлопушка',
        connectedById: HEAD_USER_ID,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await expect(service.resolveProviderForStudio(STUDIO_ID)).rejects.toBeInstanceOf(
        ValidationException,
      );
    });

    it('возвращает LocalDevStorageProvider, если студия не подключала Google Диск', async () => {
      const resolved = await service.resolveProviderForStudio(STUDIO_ID);

      expect(resolved.provider).toBe(localDev);
      expect(resolved.credentials).toEqual({
        provider: StorageProvider.LOCAL_DEV,
      });
    });

    it('возвращает LocalDevStorageProvider, если Google OAuth2 не настроен на сервере', async () => {
      googleDrive.configured = false;
      repo.connections.set(STUDIO_ID, {
        id: 'conn-1',
        studioId: STUDIO_ID,
        provider: StorageProvider.GOOGLE_DRIVE,
        encryptedRefreshToken: cipher.encrypt('decrypted-refresh-token'),
        accountEmail: 'studio@gmail.com',
        rootFolderId: 'root-folder-42',
        rootFolderName: 'Хлопушка',
        connectedById: HEAD_USER_ID,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const resolved = await service.resolveProviderForStudio(STUDIO_ID);

      expect(resolved.provider).toBe(localDev);
      expect(resolved.credentials).toEqual({
        provider: StorageProvider.LOCAL_DEV,
      });
    });
  });

  describe('readDevFileForUser', () => {
    const storedFile: IDevStoredFile = {
      fileId: FILE_ID,
      fileName: 'сценарий.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 5,
      buffer: Buffer.from('hello'),
    };

    it('отдаёт файл пользователю, у которого есть доступ к проекту вложения', async () => {
      repo.devFileAccess.add(`${FILE_ID}:${MEMBER_USER_ID}`);
      localDev.files.set(FILE_ID, storedFile);

      const result = await service.readDevFileForUser(FILE_ID, MEMBER_USER_ID);

      expect(result).toEqual(storedFile);
      expect(localDev.readCalls).toEqual([FILE_ID]);
    });

    it('кидает AccessDeniedException PROJECT_ACCESS_DENIED, если у пользователя нет доступа', async () => {
      localDev.files.set(FILE_ID, storedFile);

      const act = service.readDevFileForUser(FILE_ID, MEMBER_USER_ID);

      await expect(act).rejects.toBeInstanceOf(AccessDeniedException);
      await expect(act).rejects.toMatchObject({
        code: ErrorCodes.PROJECT_ACCESS_DENIED,
        value: FILE_ID,
      });
      expect(localDev.readCalls).toHaveLength(0);
    });

    it('кидает NotFoundException ATTACHMENT_NOT_FOUND, если файл отсутствует на диске', async () => {
      repo.devFileAccess.add(`${FILE_ID}:${HEAD_USER_ID}`);

      const act = service.readDevFileForUser(FILE_ID, HEAD_USER_ID);

      await expect(act).rejects.toBeInstanceOf(NotFoundException);
      await expect(act).rejects.toMatchObject({
        code: ErrorCodes.ATTACHMENT_NOT_FOUND,
        value: FILE_ID,
      });
    });
  });

  describe('readDevFileStreamForUser', () => {
    const storedFile: IDevStoredFile = {
      fileId: FILE_ID,
      fileName: 'видео.mp4',
      mimeType: 'video/mp4',
      sizeBytes: 5,
      buffer: Buffer.from('hello'),
    };

    it('возвращает поток файла пользователю с доступом к проекту', async () => {
      repo.devFileAccess.add(`${FILE_ID}:${MEMBER_USER_ID}`);
      localDev.files.set(FILE_ID, storedFile);

      const result = await service.readDevFileStreamForUser(FILE_ID, MEMBER_USER_ID);
      const chunks: Buffer[] = [];
      for await (const chunk of result.stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
      }

      expect(result.fileName).toBe('видео.mp4');
      expect(result.mimeType).toBe('video/mp4');
      expect(result.sizeBytes).toBe(5);
      expect(Buffer.concat(chunks).toString('utf8')).toBe('hello');
      expect(localDev.readStreamCalls).toEqual([FILE_ID]);
    });

    it('кидает AccessDeniedException PROJECT_ACCESS_DENIED без обращения к диску при отсутствии доступа', async () => {
      localDev.files.set(FILE_ID, storedFile);

      await expect(service.readDevFileStreamForUser(FILE_ID, MEMBER_USER_ID)).rejects.toMatchObject({
        code: ErrorCodes.PROJECT_ACCESS_DENIED,
        value: FILE_ID,
      });
      expect(localDev.readStreamCalls).toHaveLength(0);
    });

    it('кидает NotFoundException ATTACHMENT_NOT_FOUND, если поток вернул null', async () => {
      repo.devFileAccess.add(`${FILE_ID}:${HEAD_USER_ID}`);

      await expect(service.readDevFileStreamForUser(FILE_ID, HEAD_USER_ID)).rejects.toMatchObject({
        code: ErrorCodes.ATTACHMENT_NOT_FOUND,
        value: FILE_ID,
      });
    });
  });

  describe('writeDevUploadChunk', () => {
    it('делегирует запись чанка в LocalDevStorageProvider.writeResumableChunk', async () => {
      const payload = Buffer.from('chunk-bytes', 'utf8');
      localDev.nextChunkResult = {
        completed: true,
        receivedBytes: payload.length,
        totalBytes: payload.length,
        providerFileId: FILE_ID,
      };

      const result = await service.writeDevUploadChunk(
        'session-123',
        payload,
        `bytes 0-${payload.length - 1}/${payload.length}`,
      );

      expect(result).toEqual({
        completed: true,
        receivedBytes: payload.length,
        totalBytes: payload.length,
        providerFileId: FILE_ID,
      });
      expect(localDev.chunkCalls).toEqual([
        {
          providerSessionId: 'session-123',
          source: payload,
          contentRange: `bytes 0-${payload.length - 1}/${payload.length}`,
        },
      ]);
    });
  });
});
