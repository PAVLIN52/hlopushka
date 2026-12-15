import { Test } from '@nestjs/testing';

import { StorageProvider } from '@hlopushka/shared';

import {
  CustomException,
  ErrorCodes,
  NotFoundException,
  ValidationException,
} from '@/core/exceptions';
import { AppLogger, LogLevel } from '@/core/patterns/singleton';

import { APP_CONFIG, AppConfig, loadConfig } from '@/config/app.config';

import { GoogleDriveStorageProvider } from './google-drive.storage-provider';
import { LocalDevStorageProvider } from './local-dev.storage-provider';
import { StorageInfraModule } from './storage-infra.module';
import { IStorageCredentials } from './storage-provider.interface';
import { TokenCipher } from './token-cipher';

const VALID_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: 'postgresql://hlopushka:hlopushka@localhost:5432/hlopushka',
  JWT_ACCESS_SECRET: 'access-secret-for-unit-tests-0123456789',
  JWT_REFRESH_SECRET: 'refresh-secret-for-unit-tests-0123456789',
};

const GOOGLE_ENV: NodeJS.ProcessEnv = {
  ...VALID_ENV,
  APP_ENCRYPTION_KEY: 'encryption-key-for-unit-tests-0123456789',
  GOOGLE_CLIENT_ID: 'test-google-client-id.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'super-secret-google-client-secret-value',
  GOOGLE_REDIRECT_URI: 'https://studio.hlopushka.local/api/storage/google/callback',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('loadConfig (шифрование и хранилище)', () => {
  it('использует jwtAccessSecret как encryptionKey по умолчанию и задаёт лимит 50 МБ', () => {
    const config = loadConfig(VALID_ENV);

    expect(config.encryptionKey).toBe(VALID_ENV.JWT_ACCESS_SECRET);
    expect(config.storageMaxUploadBytes).toBe(50 * 1024 * 1024);
    expect(config.googleDrive).toBeNull();
  });

  it('использует APP_ENCRYPTION_KEY при достаточной длине и отклоняет слишком короткий ключ', () => {
    const customKey = 'custom-encryption-key-0123456789abcdef';
    const config = loadConfig({ ...VALID_ENV, APP_ENCRYPTION_KEY: `  ${customKey}  ` });
    expect(config.encryptionKey).toBe(customKey);

    expect(() =>
      loadConfig({ ...VALID_ENV, APP_ENCRYPTION_KEY: 'too-short-key' }),
    ).toThrow(ValidationException);
  });

  it('корректно разбирает STORAGE_MAX_UPLOAD_MB и валидирует NaN', () => {
    const config = loadConfig({ ...VALID_ENV, STORAGE_MAX_UPLOAD_MB: '12' });
    expect(config.storageMaxUploadBytes).toBe(12 * 1024 * 1024);

    const clamped = loadConfig({ ...VALID_ENV, STORAGE_MAX_UPLOAD_MB: '0' });
    expect(clamped.storageMaxUploadBytes).toBe(1 * 1024 * 1024);

    expect(() =>
      loadConfig({ ...VALID_ENV, STORAGE_MAX_UPLOAD_MB: 'not-a-number' }),
    ).toThrow(ValidationException);
  });

  it('возвращает googleDrive только при наличии обоих GOOGLE_CLIENT_ID и GOOGLE_CLIENT_SECRET', () => {
    expect(
      loadConfig({ ...VALID_ENV, GOOGLE_CLIENT_ID: 'only-id' }).googleDrive,
    ).toBeNull();
    expect(
      loadConfig({ ...VALID_ENV, GOOGLE_CLIENT_SECRET: 'only-secret' }).googleDrive,
    ).toBeNull();

    const withDefaultRedirect = loadConfig({
      ...VALID_ENV,
      APP_PUBLIC_API_URL: 'https://api.hlopushka.local/api/',
      GOOGLE_CLIENT_ID: 'cid',
      GOOGLE_CLIENT_SECRET: 'csecret',
    });
    expect(withDefaultRedirect.googleDrive).toEqual({
      clientId: 'cid',
      clientSecret: 'csecret',
      redirectUri: 'https://api.hlopushka.local/api/storage/google/callback',
    });

    const withCustomRedirect = loadConfig(GOOGLE_ENV);
    expect(withCustomRedirect.googleDrive).toEqual({
      clientId: GOOGLE_ENV.GOOGLE_CLIENT_ID,
      clientSecret: GOOGLE_ENV.GOOGLE_CLIENT_SECRET,
      redirectUri: GOOGLE_ENV.GOOGLE_REDIRECT_URI,
    });
  });
});

describe('TokenCipher', () => {
  const config = loadConfig(GOOGLE_ENV);
  const cipher = new TokenCipher(config);

  it('шифрует и расшифровывает токены с AES-256-GCM и случайным IV', () => {
    const secret = '1//0gRefreshToken-кириллица-🎬';
    const first = cipher.encrypt(secret);
    const second = cipher.encrypt(secret);

    expect(first).not.toBe(second);
    expect(first).toMatch(/^v1:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
    expect(cipher.decrypt(first)).toBe(secret);
    expect(cipher.decrypt(second)).toBe(secret);
    expect(cipher.decrypt(cipher.encrypt(''))).toBe('');
  });

  it('выбрасывает CustomException при повреждении формата, тега, шифротекста или неверном ключе', () => {
    const encrypted = cipher.encrypt('sensitive-refresh-token');
    const [version, iv, tag, body] = encrypted.split(':');
    const tamperedBody = `${body!.slice(0, -2)}${body!.endsWith('ff') ? '00' : 'ff'}`;
    const tamperedTag = `${tag!.slice(0, -2)}${tag!.endsWith('ff') ? '00' : 'ff'}`;

    expect(() => cipher.decrypt('invalid-payload')).toThrow(CustomException);
    expect(() => cipher.decrypt(`v2:${iv}:${tag}:${body}`)).toThrow(CustomException);
    expect(() => cipher.decrypt(`${version}:${iv}:${tamperedTag}:${body}`)).toThrow(CustomException);
    expect(() => cipher.decrypt(`${version}:${iv}:${tag}:${tamperedBody}`)).toThrow(CustomException);

    const otherCipher = new TokenCipher(
      loadConfig({
        ...VALID_ENV,
        APP_ENCRYPTION_KEY: 'completely-different-key-0123456789abcd',
      }),
    );
    expect(() => otherCipher.decrypt(encrypted)).toThrow(CustomException);
  });

  it('подписывает и проверяет OAuth state с HMAC-SHA256, отклоняя подделку и истёкший TTL', () => {
    const state = cipher.signState({ studioId: 'studio-1', userId: 'user-7' }, 120);
    expect(cipher.verifyState(state)).toEqual({ studioId: 'studio-1', userId: 'user-7' });

    const [encoded, sig] = state.split('.');
    const tamperedSig = `${sig!.slice(0, -1)}${sig!.endsWith('a') ? 'b' : 'a'}`;
    expect(() => cipher.verifyState(`${encoded}.${tamperedSig}`)).toThrow(ValidationException);
    expect(() => cipher.verifyState('malformed')).toThrow(ValidationException);

    const expiredState = cipher.signState({ studioId: 'studio-1' }, -1);
    expect(() => cipher.verifyState(expiredState)).toThrow(ValidationException);
  });
});

describe('LocalDevStorageProvider', () => {
  const config = loadConfig(VALID_ENV);
  const devCredentials: IStorageCredentials = {
    provider: StorageProvider.LOCAL_DEV,
    rootFolderName: 'Хлопушка',
  };

  let provider: LocalDevStorageProvider;
  const createdFiles: string[] = [];

  beforeEach(() => {
    provider = new LocalDevStorageProvider(config);
  });

  afterEach(async () => {
    for (const fileId of createdFiles.splice(0)) {
      await provider.deleteFile(fileId, devCredentials);
    }
    provider.dispose();
  });

  it('кэширует папки проекта через StorageFolderCacheProxy и сбрасывает кэш по студии', async () => {
    const first = await provider.ensureProjectFolder({
      studioId: 'studio-1',
      studioName: 'Киноцех',
      projectId: 'proj-1',
      projectTitle: 'Короткий метр',
      subfolder: 'Материалы',
      credentials: devCredentials,
    });
    expect(first.name).toBe('Хлопушка / Киноцех / Короткий метр / Материалы');

    // При повторном вызове с тем же ключом прокси возвращает кэшированное значение.
    const cached = await provider.ensureProjectFolder({
      studioId: 'studio-1',
      studioName: 'Киноцех (переименована)',
      projectId: 'proj-1',
      projectTitle: 'Короткий метр',
      subfolder: 'Материалы',
      credentials: devCredentials,
    });
    expect(cached).toEqual(first);

    provider.invalidateStudioCache('studio-1');

    const refreshed = await provider.ensureProjectFolder({
      studioId: 'studio-1',
      studioName: 'Киноцех (переименована)',
      projectId: 'proj-1',
      projectTitle: 'Короткий метр',
      subfolder: 'Материалы',
      credentials: devCredentials,
    });
    expect(refreshed.name).toBe('Хлопушка / Киноцех (переименована) / Короткий метр / Материалы');
  });

  it('загружает, читает и идемпотентно удаляет файл в os.tmpdir()', async () => {
    const content = Buffer.from('Сцена 1, дубль 3 — звук записан', 'utf8');
    const uploaded = await provider.uploadFile({
      folderId: 'dev-folder:studio-1:proj-1:Материалы',
      fileName: 'scene-1.txt',
      mimeType: 'text/plain',
      buffer: content,
      credentials: devCredentials,
    });
    createdFiles.push(uploaded.providerFileId);

    expect(uploaded.provider).toBe(StorageProvider.LOCAL_DEV);
    expect(uploaded.sizeBytes).toBe(content.length);
    expect(uploaded.webViewLink).toBe(
      `${config.publicApiUrl}/storage/dev-files/${uploaded.providerFileId}`,
    );

    const stored = await provider.readDevFile(uploaded.providerFileId);
    expect(stored.fileName).toBe('scene-1.txt');
    expect(stored.mimeType).toBe('text/plain');
    expect(stored.buffer.equals(content)).toBe(true);

    await provider.deleteFile(uploaded.providerFileId, devCredentials);
    await expect(provider.deleteFile(uploaded.providerFileId, devCredentials)).resolves.toBeUndefined();
    await expect(provider.readDevFile(uploaded.providerFileId)).rejects.toThrow(NotFoundException);
    await expect(provider.readDevFile('../etc/passwd')).rejects.toThrow(NotFoundException);
  });
});

describe('GoogleDriveStorageProvider', () => {
  const credentials: IStorageCredentials = {
    provider: StorageProvider.GOOGLE_DRIVE,
    refreshToken: 'very-secret-refresh-token-value',
    rootFolderId: 'root-folder-id',
    rootFolderName: 'Хлопушка',
    accountEmail: 'head@studio.local',
  };

  let fetchSpy: jest.SpyInstance;
  const logs: Array<{ line: string; level: LogLevel }> = [];

  beforeEach(() => {
    logs.length = 0;
    AppLogger.getInstance().setSink((line, level) => logs.push({ line, level }));
    fetchSpy = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    AppLogger.getInstance().setSink(null);
    jest.restoreAllMocks();
  });

  it('определяет настроенность OAuth2 и строит корректный URL авторизации', () => {
    const unconfigured = new GoogleDriveStorageProvider(loadConfig(VALID_ENV));
    expect(unconfigured.isConfigured()).toBe(false);
    expect(() => unconfigured.buildAuthUrl('signed-state')).toThrow(CustomException);

    const configured = new GoogleDriveStorageProvider(loadConfig(GOOGLE_ENV));
    expect(configured.isConfigured()).toBe(true);

    const authUrl = new URL(configured.buildAuthUrl('signed-state-123'));
    expect(`${authUrl.origin}${authUrl.pathname}`).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth',
    );
    expect(authUrl.searchParams.get('client_id')).toBe(GOOGLE_ENV.GOOGLE_CLIENT_ID);
    expect(authUrl.searchParams.get('redirect_uri')).toBe(GOOGLE_ENV.GOOGLE_REDIRECT_URI);
    expect(authUrl.searchParams.get('access_type')).toBe('offline');
    expect(authUrl.searchParams.get('prompt')).toBe('consent');
    expect(authUrl.searchParams.get('state')).toBe('signed-state-123');
    expect(authUrl.searchParams.get('scope')).toContain('drive.file');
    expect(authUrl.searchParams.get('scope')).toContain('userinfo.email');

    unconfigured.dispose();
    configured.dispose();
  });

  it('обменивает OAuth2 code на refreshToken, email и корневую папку «Хлопушка»', async () => {
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({ access_token: 'access-1', refresh_token: 'refresh-1' }),
      )
      .mockResolvedValueOnce(jsonResponse({ email: 'director@hlopushka.local' }))
      .mockResolvedValueOnce(jsonResponse({ files: [] }))
      .mockResolvedValueOnce(
        jsonResponse({ id: 'root-99', name: 'Хлопушка', webViewLink: 'https://drive.google.com/root-99' }),
      );

    const provider = new GoogleDriveStorageProvider(loadConfig(GOOGLE_ENV));
    const result = await provider.exchangeAuthCode('oauth-code-42');

    expect(result).toEqual({
      refreshToken: 'refresh-1',
      accountEmail: 'director@hlopushka.local',
      rootFolderId: 'root-99',
      rootFolderName: 'Хлопушка',
    });
    expect(fetchSpy).toHaveBeenCalledTimes(4);

    provider.dispose();
  });

  it('создаёт цепочку папок проекта и кэширует результат в StorageFolderCacheProxy', async () => {
    fetchSpy
      // 1. Обновление access_token
      .mockResolvedValueOnce(jsonResponse({ access_token: 'access-folder' }))
      // 2. Поиск папки студии — найдена
      .mockResolvedValueOnce(jsonResponse({ files: [{ id: 'studio-dir', name: 'Киноцех' }] }))
      // 3. Поиск папки проекта — не найдена → 4. Создание
      .mockResolvedValueOnce(jsonResponse({ files: [] }))
      .mockResolvedValueOnce(jsonResponse({ id: 'proj-dir', name: 'Клип' }))
      // 5. Поиск подпапки «Материалы» — не найдена → 6. Создание
      .mockResolvedValueOnce(jsonResponse({ files: [] }))
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'materials-dir',
          name: 'Материалы',
          webViewLink: 'https://drive.google.com/drive/folders/materials-dir',
        }),
      );

    const provider = new GoogleDriveStorageProvider(loadConfig(GOOGLE_ENV));
    const input = {
      studioId: 'studio-1',
      studioName: 'Киноцех',
      projectId: 'project-1',
      projectTitle: 'Клип',
      subfolder: 'Материалы',
      credentials,
    };

    const first = await provider.ensureProjectFolder(input);
    expect(first).toEqual({
      folderId: 'materials-dir',
      name: 'Материалы',
      webViewLink: 'https://drive.google.com/drive/folders/materials-dir',
    });
    expect(fetchSpy).toHaveBeenCalledTimes(6);

    // Повторный вызов обслуживается из StorageFolderCacheProxy без сетевых запросов.
    const second = await provider.ensureProjectFolder(input);
    expect(second).toEqual(first);
    expect(fetchSpy).toHaveBeenCalledTimes(6);

    // После сброса кэша студии выполняется новый запрос.
    provider.invalidateStudioCache('studio-1');
    fetchSpy
      .mockResolvedValueOnce(jsonResponse({ access_token: 'access-folder-2' }))
      .mockResolvedValueOnce(jsonResponse({ files: [{ id: 'studio-dir', name: 'Киноцех' }] }))
      .mockResolvedValueOnce(jsonResponse({ files: [{ id: 'proj-dir', name: 'Клип' }] }))
      .mockResolvedValueOnce(jsonResponse({ files: [{ id: 'materials-dir', name: 'Материалы' }] }));

    const third = await provider.ensureProjectFolder(input);
    expect(third.folderId).toBe('materials-dir');
    expect(fetchSpy).toHaveBeenCalledTimes(10);

    provider.dispose();
  });

  it('загружает файл через multipart upload и возвращает метаданные', async () => {
    fetchSpy
      .mockResolvedValueOnce(jsonResponse({ access_token: 'access-upload' }))
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'drive-file-777',
          webViewLink: 'https://drive.google.com/file/d/drive-file-777/view',
          size: '11',
        }),
      );

    const provider = new GoogleDriveStorageProvider(loadConfig(GOOGLE_ENV));
    const payload = Buffer.from('hello drive', 'utf8');
    const result = await provider.uploadFile({
      folderId: 'materials-dir',
      fileName: 'storyboard.pdf',
      mimeType: 'application/pdf',
      buffer: payload,
      credentials,
    });

    expect(result).toEqual({
      provider: StorageProvider.GOOGLE_DRIVE,
      providerFileId: 'drive-file-777',
      webViewLink: 'https://drive.google.com/file/d/drive-file-777/view',
      sizeBytes: 11,
    });

    const [uploadUrl, uploadInit] = fetchSpy.mock.calls[1] as [string, RequestInit];
    expect(uploadUrl).toBe(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink,size',
    );
    expect(uploadInit.method).toBe('POST');
    expect((uploadInit.headers as Record<string, string>)['Content-Type']).toMatch(
      /^multipart\/related; boundary=hlopushka_/,
    );
    const bodyText = (uploadInit.body as Buffer).toString('utf8');
    expect(bodyText).toContain('"name":"storyboard.pdf"');
    expect(bodyText).toContain('"parents":["materials-dir"]');
    expect(bodyText).toContain('hello drive');

    provider.dispose();
  });

  it('удаляет файл и идемпотентно игнорирует 404', async () => {
    fetchSpy
      .mockResolvedValueOnce(jsonResponse({ access_token: 'access-del-1' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse({ access_token: 'access-del-2' }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));

    const provider = new GoogleDriveStorageProvider(loadConfig(GOOGLE_ENV));

    await expect(provider.deleteFile('file-1', credentials)).resolves.toBeUndefined();
    await expect(provider.deleteFile('file-missing', credentials)).resolves.toBeUndefined();

    const [deleteUrl, deleteInit] = fetchSpy.mock.calls[1] as [string, RequestInit];
    expect(deleteUrl).toBe('https://www.googleapis.com/drive/v3/files/file-1');
    expect(deleteInit.method).toBe('DELETE');

    provider.dispose();
  });

  it('бросает CustomException(STORAGE_PROVIDER_ERROR) без утечки refresh_token и client_secret', async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ error: 'invalid_grant' }, 400),
    );

    const provider = new GoogleDriveStorageProvider(loadConfig(GOOGLE_ENV));

    let caught: unknown;
    try {
      await provider.deleteFile('file-1', credentials);
    } catch (err: unknown) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(CustomException);
    const customErr = caught as CustomException;
    expect(customErr.code).toBe(ErrorCodes.STORAGE_PROVIDER_ERROR);
    expect(customErr.message).not.toContain(credentials.refreshToken!);
    expect(customErr.message).not.toContain(GOOGLE_ENV.GOOGLE_CLIENT_SECRET!);

    const combinedLogs = logs.map((entry) => entry.line).join('\n');
    expect(combinedLogs).not.toContain(credentials.refreshToken!);
    expect(combinedLogs).not.toContain(GOOGLE_ENV.GOOGLE_CLIENT_SECRET!);

    provider.dispose();
  });
});

describe('StorageInfraModule', () => {
  it('регистрирует TokenCipher и провайдеры и вызывает dispose() в onModuleDestroy', async () => {
    const config: AppConfig = loadConfig(GOOGLE_ENV);
    const moduleRef = await Test.createTestingModule({
      imports: [StorageInfraModule],
    })
      .overrideProvider(APP_CONFIG)
      .useValue(config)
      .compile();

    const cipher = moduleRef.get(TokenCipher);
    const googleProvider = moduleRef.get(GoogleDriveStorageProvider);
    const localProvider = moduleRef.get(LocalDevStorageProvider);

    expect(cipher).toBeInstanceOf(TokenCipher);
    expect(googleProvider).toBeInstanceOf(GoogleDriveStorageProvider);
    expect(localProvider).toBeInstanceOf(LocalDevStorageProvider);

    const googleDisposeSpy = jest.spyOn(googleProvider, 'dispose');
    const localDisposeSpy = jest.spyOn(localProvider, 'dispose');

    await moduleRef.close();

    expect(googleDisposeSpy).toHaveBeenCalledTimes(1);
    expect(localDisposeSpy).toHaveBeenCalledTimes(1);
  });
});
