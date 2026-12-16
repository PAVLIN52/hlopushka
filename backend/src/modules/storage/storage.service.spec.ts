import type { Readable } from 'node:stream';

import { StorageProvider, StudioRole } from '@hlopushka/shared';

import {
  AccessDeniedException,
  ErrorCodes,
  NotFoundException,
  ValidationException,
} from '@/core/exceptions';

import { AppConfig } from '@/config/app.config';
import {
  GoogleDriveStorageProvider,
  IDevStoredFile,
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

  public async findByStudioId(studioId: string): Promise<StudioStorageConnectionRecord | null> {
    return this.connections.get(studioId) ?? null;
  }

  public async upsertConnection(
    data: UpsertStudioStorageConnectionData,
  ): Promise<StudioStorageConnectionRecord> {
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

  public async deleteByStudioId(studioId: string): Promise<boolean> {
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

    service = new StorageService(
      repo as unknown as StorageRepository,
      cipher,
      googleDrive as unknown as GoogleDriveStorageProvider,
      localDev as unknown as LocalDevStorageProvider,
      studios as unknown as StudiosService,
      config,
    );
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

    it('подписывает state с studioId и userId и возвращает authUrl', () => {
      const result = service.getGoogleAuthUrl(STUDIO_ID, HEAD_USER_ID);
      const parsedUrl = new URL(result.authUrl);
      const state = parsedUrl.searchParams.get('state');

      expect(state).toBeTruthy();
      expect(cipher.verifyState(state as string)).toEqual({
        studioId: STUDIO_ID,
        userId: HEAD_USER_ID,
      });
    });
  });

  describe('handleGoogleCallback', () => {
    it('проверяет роль HEAD, шифрует refresh_token, сохраняет подключение и сбрасывает кэш', async () => {
      const state = cipher.signState({ studioId: STUDIO_ID, userId: HEAD_USER_ID });

      const redirectUrl = await service.handleGoogleCallback('oauth-code-123', state);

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
      expect(saved?.encryptedRefreshToken).not.toContain('plain-google-refresh-token');
      expect(cipher.decrypt(saved?.encryptedRefreshToken as string)).toBe(
        'plain-google-refresh-token',
      );
    });

    it('отклоняет callback, если пользователь больше не HEAD студии (ROLE_FORBIDDEN)', async () => {
      const state = cipher.signState({ studioId: STUDIO_ID, userId: MEMBER_USER_ID });

      const act = service.handleGoogleCallback('oauth-code-123', state);

      await expect(act).rejects.toBeInstanceOf(AccessDeniedException);
      await expect(act).rejects.toMatchObject({ code: ErrorCodes.ROLE_FORBIDDEN });
      expect(googleDrive.exchangeCalls).toHaveLength(0);
      expect(repo.connections.size).toBe(0);
    });

    it('отклоняет callback с подделанным state (ValidationException)', async () => {
      const act = service.handleGoogleCallback('oauth-code-123', 'tampered.signature');

      await expect(act).rejects.toBeInstanceOf(ValidationException);
      expect(googleDrive.exchangeCalls).toHaveLength(0);
    });

    it('отклоняет callback без code (ValidationException)', async () => {
      const state = cipher.signState({ studioId: STUDIO_ID, userId: HEAD_USER_ID });

      const act = service.handleGoogleCallback('', state);

      await expect(act).rejects.toBeInstanceOf(ValidationException);
      expect(googleDrive.exchangeCalls).toHaveLength(0);
    });
  });

  describe('disconnect', () => {
    it('удаляет запись из БД и инвалидирует кэш обоих провайдеров', async () => {
      repo.connections.set(STUDIO_ID, {
        id: 'conn-1',
        studioId: STUDIO_ID,
        provider: StorageProvider.GOOGLE_DRIVE,
        encryptedRefreshToken: cipher.encrypt('secret-refresh'),
        accountEmail: 'studio@gmail.com',
        rootFolderId: 'root-1',
        rootFolderName: 'Хлопушка',
        connectedById: HEAD_USER_ID,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await service.disconnect(STUDIO_ID);

      expect(repo.deleteCalls).toEqual([STUDIO_ID]);
      expect(repo.connections.has(STUDIO_ID)).toBe(false);
      expect(googleDrive.invalidatedStudios).toEqual([STUDIO_ID]);
      expect(localDev.invalidatedStudios).toEqual([STUDIO_ID]);
    });
  });

  describe('resolveProviderForStudio', () => {
    it('возвращает GoogleDriveStorageProvider с расшифрованным токеном при активном подключении', async () => {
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

      expect(resolved.provider).toBe(googleDrive);
      expect(resolved.credentials).toEqual({
        provider: StorageProvider.GOOGLE_DRIVE,
        refreshToken: 'decrypted-refresh-token',
        rootFolderId: 'root-folder-42',
        rootFolderName: 'Хлопушка',
        accountEmail: 'studio@gmail.com',
      });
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
