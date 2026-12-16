import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import { StorageProvider } from '@hlopushka/shared';

import { CustomException, ErrorCodes, ValidationException } from '@/core/exceptions';
import {
  IStorageFolderMeta,
  IStorageFolderResolver,
  StorageFolderCacheProxy,
} from '@/core/patterns/proxy';
import { AppLogger } from '@/core/patterns/singleton';

import { APP_CONFIG, AppConfig, IGoogleDriveConfig } from '@/config/app.config';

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
} from './storage-provider.interface';

const LOG_CONTEXT = 'GoogleDriveStorage';
const DEFAULT_ROOT_FOLDER_NAME = 'Хлопушка';
const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';
const RESUMABLE_CHUNK_SIZE_BYTES = 16 * 1024 * 1024;
const FETCH_JSON_TIMEOUT_MS = 15_000;
const CREATE_RESUMABLE_TIMEOUT_MS = 15_000;
const ABORT_RESUMABLE_TIMEOUT_MS = 10_000;
const DELETE_FILE_TIMEOUT_MS = 15_000;
const UPLOAD_FILE_TIMEOUT_MS = 60_000;
const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v2/userinfo';
const GOOGLE_DRIVE_FILES_ENDPOINT = 'https://www.googleapis.com/drive/v3/files';
const GOOGLE_DRIVE_UPLOAD_ENDPOINT = 'https://www.googleapis.com/upload/drive/v3/files';
const GOOGLE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

/** Результат обмена authorization code на долгоживущий токен и корневую папку Google Диска. */
export interface IGoogleOAuthExchangeResult {
  readonly refreshToken: string;
  readonly accountEmail: string;
  readonly rootFolderId: string;
  readonly rootFolderName: string;
}

interface IGoogleTokenResponse {
  access_token?: string;
  refresh_token?: string;
}

interface IGoogleUserInfoResponse {
  email?: string;
}

interface IGoogleDriveFileItem {
  id?: string;
  name?: string;
  mimeType?: string;
  webViewLink?: string;
  size?: string;
  parents?: string[];
  trashed?: boolean;
}

interface IGoogleDriveListResponse {
  files?: IGoogleDriveFileItem[];
}

interface IPendingFolderStep {
  readonly name: string;
  readonly parentId: string | null;
  readonly getAccessToken: () => Promise<string>;
}

function escapeDriveQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function sanitizeHeaderValue(value: string, fallback = ''): string {
  const cleaned = value.replace(/[\r\n]+/g, '').trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

function sanitizeFileName(value: string): string {
  return value.replace(/[\r\n\0]+/g, ' ').trim();
}

function sanitizeFolderSegment(segment: string): string {
  let result = '';
  for (const ch of segment) {
    const code = ch.charCodeAt(0);
    if (ch === '/' || ch === '\\' || code <= 0x1f || code === 0x7f) {
      continue;
    }
    result += ch;
  }
  return result.trim();
}

function collectExtraSegments(
  subfolder?: string,
  subfolderSegments?: readonly string[],
): string[] {
  const segments: string[] = [];
  if (subfolder) {
    const cleaned = sanitizeFolderSegment(subfolder);
    if (cleaned.length > 0) {
      segments.push(cleaned);
    }
  }
  if (subfolderSegments) {
    for (const segment of subfolderSegments) {
      const cleaned = sanitizeFolderSegment(segment);
      if (cleaned.length > 0) {
        segments.push(cleaned);
      }
    }
  }
  return segments;
}

function buildDriveFolderUrl(folderId: string): string {
  return `https://drive.google.com/drive/folders/${encodeURIComponent(folderId)}`;
}

function buildDriveFileUrl(fileId: string): string {
  return `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`;
}

function isHttpsUrl(value: string): boolean {
  if (!value.startsWith('https://')) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Инфраструктурный адаптер Google Drive API v3 на базе нативного `fetch`.
 *
 * - Реализует `IStorageProvider` (паттерн Adapter / Strategy, принцип V).
 * - Поуровнево кэширует и дедуплицирует `folderId` иерархии
 *   `Хлопушка / <Студия> / <Проект> / <Подпапка> / ...` через `StorageFolderCacheProxy` (паттерн Proxy).
 * - Поддерживает прямую чанковую загрузку через Google Drive Resumable Upload API.
 * - Освобождает внутренние ресурсы кэша в `dispose()` (принцип IV).
 * - Никогда не записывает `refresh_token`, `access_token` или `client_secret` в логи и ошибки.
 */
@Injectable()
export class GoogleDriveStorageProvider implements IStorageProvider {
  public readonly provider = StorageProvider.GOOGLE_DRIVE;

  private readonly logger = AppLogger.getInstance();
  private readonly pendingSteps = new Map<string, IPendingFolderStep>();
  private readonly folderProxy: StorageFolderCacheProxy;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    const realResolver: IStorageFolderResolver = {
      resolveFolder: (key: string) => this.resolveFolderStep(key),
      dispose: () => {
        this.pendingSteps.clear();
      },
    };
    this.folderProxy = new StorageFolderCacheProxy(realResolver);
  }

  /** Проверяет, заданы ли `GOOGLE_CLIENT_ID` и `GOOGLE_CLIENT_SECRET` в конфигурации. */
  public isConfigured(): boolean {
    return this.config.googleDrive !== null;
  }

  /** Формирует URL перенаправления на страницу согласия Google OAuth2. */
  public buildAuthUrl(state: string): string {
    const driveConfig = this.requireDriveConfig();
    const params = new URLSearchParams({
      client_id: driveConfig.clientId,
      redirect_uri: driveConfig.redirectUri,
      response_type: 'code',
      scope: GOOGLE_OAUTH_SCOPES,
      access_type: 'offline',
      prompt: 'consent',
      state,
    });
    return `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
  }

  /**
   * Обменивает OAuth2 `code` на `refresh_token`, получает email пользователя
   * и гарантирует наличие корневой папки `Хлопушка` на Google Диске.
   */
  public async exchangeAuthCode(code: string): Promise<IGoogleOAuthExchangeResult> {
    const driveConfig = this.requireDriveConfig();
    const body = new URLSearchParams({
      code,
      client_id: driveConfig.clientId,
      client_secret: driveConfig.clientSecret,
      redirect_uri: driveConfig.redirectUri,
      grant_type: 'authorization_code',
    });

    const tokenData = await this.fetchJson<IGoogleTokenResponse>(
      GOOGLE_TOKEN_ENDPOINT,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      },
      'обмен OAuth2-кода',
    );

    if (!tokenData.access_token || !tokenData.refresh_token) {
      throw new CustomException(
        'Google OAuth2 не вернул refresh_token. Повторите подключение с подтверждением доступа.',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    const userInfo = await this.fetchJson<IGoogleUserInfoResponse>(
      GOOGLE_USERINFO_ENDPOINT,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      },
      'получение профиля Google',
    );

    if (!userInfo.email) {
      throw new CustomException(
        'Не удалось получить email аккаунта Google',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    const rootFolder = await this.findOrCreateFolder(
      tokenData.access_token,
      DEFAULT_ROOT_FOLDER_NAME,
      null,
    );

    return {
      refreshToken: tokenData.refresh_token,
      accountEmail: userInfo.email,
      rootFolderId: rootFolder.folderId,
      rootFolderName: rootFolder.name,
    };
  }

  /**
   * Находит или создаёт цепочку папок
   * `Хлопушка / <studioName> / <projectTitle> / <subfolder> / ...subfolderSegments`,
   * поуровнево кэшируя и дедуплицируя каждый префикс в `StorageFolderCacheProxy`.
   */
  public async ensureProjectFolder(input: IEnsureProjectFolderInput): Promise<IStorageFolderMeta> {
    let tokenPromise: Promise<string> | null = null;
    const getAccessToken = (): Promise<string> => {
      if (!tokenPromise) {
        tokenPromise = this.refreshAccessToken(input.credentials);
      }
      return tokenPromise;
    };

    const rootName = input.credentials.rootFolderName?.trim() || DEFAULT_ROOT_FOLDER_NAME;
    let currentFolder: IStorageFolderMeta;
    if (input.credentials.rootFolderId) {
      currentFolder = {
        folderId: input.credentials.rootFolderId,
        name: rootName,
        webViewLink: buildDriveFolderUrl(input.credentials.rootFolderId),
      };
    } else {
      currentFolder = await this.resolveFolderLevel(`${input.studioId}:__root__`, {
        name: rootName,
        parentId: null,
        getAccessToken,
      });
    }

    currentFolder = await this.resolveFolderLevel(`${input.studioId}:__studio__`, {
      name: input.studioName,
      parentId: currentFolder.folderId,
      getAccessToken,
    });

    currentFolder = await this.resolveFolderLevel(`${input.studioId}:${input.projectId}`, {
      name: input.projectTitle,
      parentId: currentFolder.folderId,
      getAccessToken,
    });

    const extraSegments = collectExtraSegments(input.subfolder, input.subfolderSegments);
    const encodedPrefix: string[] = [];
    for (const segment of extraSegments) {
      encodedPrefix.push(encodeURIComponent(segment));
      const levelKey = `${input.studioId}:${input.projectId}:${encodedPrefix.join('/')}`;
      currentFolder = await this.resolveFolderLevel(levelKey, {
        name: segment,
        parentId: currentFolder.folderId,
        getAccessToken,
      });
    }

    return currentFolder;
  }

  /** Загружает файл в папку Google Диска через multipart/related upload API. */
  public async uploadFile(input: IUploadFileInput): Promise<IUploadedFileResult> {
    const accessToken = await this.refreshAccessToken(input.credentials);
    const boundary = `hlopushka_${randomUUID().replace(/-/g, '')}`;
    const metadataJson = JSON.stringify({
      name: input.fileName,
      parents: [input.folderId],
    });

    const preamble = Buffer.from(
      `--${boundary}\r\n` +
        'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
        `${metadataJson}\r\n` +
        `--${boundary}\r\n` +
        `Content-Type: ${sanitizeHeaderValue(input.mimeType, 'application/octet-stream')}\r\n\r\n`,
      'utf8',
    );
    const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    const multipartBody = Buffer.concat([preamble, input.buffer, epilogue]);

    const uploaded = await this.fetchJson<IGoogleDriveFileItem>(
      `${GOOGLE_DRIVE_UPLOAD_ENDPOINT}?uploadType=multipart&fields=id,webViewLink,size`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
          'Content-Length': String(multipartBody.length),
        },
        body: multipartBody,
      },
      'загрузка файла на Google Диск',
      UPLOAD_FILE_TIMEOUT_MS,
    );

    if (!uploaded.id) {
      throw new CustomException(
        'Google Диск не вернул идентификатор загруженного файла',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    const parsedSize = uploaded.size !== undefined ? Number(uploaded.size) : Number.NaN;
    const sizeBytes = Number.isFinite(parsedSize) ? parsedSize : input.buffer.length;
    const webViewLink = uploaded.webViewLink || buildDriveFileUrl(uploaded.id);

    return {
      provider: StorageProvider.GOOGLE_DRIVE,
      providerFileId: uploaded.id,
      webViewLink,
      sizeBytes,
    };
  }

  /**
   * Открывает resumable-сессию Google Drive для прямой чанковой загрузки из браузера.
   * Передаёт заголовок `Origin`, чтобы Google вернул CORS-заголовки для прямых `PUT`-запросов.
   */
  public async initiateResumableUpload(
    input: IInitiateResumableUploadInput,
  ): Promise<IResumableUploadInitResult> {
    const accessToken = await this.refreshAccessToken(input.credentials);
    const origin = sanitizeHeaderValue(input.clientOrigin);
    const mimeType = sanitizeHeaderValue(input.mimeType, 'application/octet-stream');

    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mimeType,
      'X-Upload-Content-Length': String(input.sizeBytes),
    };
    if (origin.length > 0) {
      headers['Origin'] = origin;
    }

    let response: Response;
    try {
      response = await fetch(
        `${GOOGLE_DRIVE_UPLOAD_ENDPOINT}?uploadType=resumable&fields=id,webViewLink,size`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            name: sanitizeFileName(input.fileName),
            parents: [input.folderId],
          }),
          signal: AbortSignal.timeout(CREATE_RESUMABLE_TIMEOUT_MS),
        },
      );
    } catch {
      this.logger.error(
        'Сетевая ошибка Google API при инициализации resumable-загрузки',
        LOG_CONTEXT,
      );
      throw new CustomException(
        'Сетевая ошибка при инициализации загрузки на Google Диск',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    if (!response.ok) {
      this.logger.error(
        `Ошибка Google API при инициализации resumable-загрузки: HTTP ${response.status}`,
        LOG_CONTEXT,
      );
      throw new CustomException(
        `Ошибка Google Диска при инициализации загрузки: HTTP ${response.status}`,
        { status: response.status },
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    const location = response.headers.get('location')?.trim() ?? '';
    if (!isHttpsUrl(location)) {
      this.logger.error(
        'Google Drive API не вернул корректный HTTPS-заголовок Location для resumable-загрузки',
        LOG_CONTEXT,
      );
      throw new CustomException(
        'Google Диск не вернул корректный URL для загрузки файла',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    return {
      provider: StorageProvider.GOOGLE_DRIVE,
      uploadUrl: location,
      directToProvider: true,
      chunkSizeBytes: RESUMABLE_CHUNK_SIZE_BYTES,
    };
  }

  /**
   * Верифицирует файл, загруженный через resumable-сессию Google Drive:
   * проверяет существование, отсутствие в корзине и принадлежность целевой папке проекта.
   */
  public async verifyResumableUpload(
    input: IVerifyResumableUploadInput,
  ): Promise<IUploadedFileResult> {
    const providerFileId = input.providerFileId?.trim() ?? '';
    if (providerFileId.length === 0) {
      throw new ValidationException(
        'Не указан идентификатор загруженного файла',
        input.providerFileId ?? null,
        ErrorCodes.VALIDATION,
      );
    }

    const accessToken = await this.refreshAccessToken(input.credentials);
    const file = await this.fetchJson<IGoogleDriveFileItem>(
      `${GOOGLE_DRIVE_FILES_ENDPOINT}/${encodeURIComponent(providerFileId)}?fields=id,name,size,mimeType,parents,trashed,webViewLink`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
      },
      'верификация загруженного файла на Google Диске',
    );

    if (
      !file.id ||
      file.trashed === true ||
      file.mimeType === FOLDER_MIME_TYPE ||
      !Array.isArray(file.parents) ||
      !file.parents.includes(input.expectedFolderId)
    ) {
      throw new ValidationException(
        'Загруженный файл не принадлежит целевой папке проекта или является папкой',
        null,
        ErrorCodes.VALIDATION,
      );
    }

    const expectedFileName = sanitizeFileName(input.fileName);
    const actualFileName = typeof file.name === 'string' ? sanitizeFileName(file.name) : '';
    if (expectedFileName.length > 0 && actualFileName !== expectedFileName) {
      throw new ValidationException(
        'Имя загруженного файла на Google Диске не соответствует заявленному',
        { actualName: actualFileName, expectedName: expectedFileName },
        ErrorCodes.VALIDATION,
      );
    }

    const parsedSize = file.size !== undefined ? Number(file.size) : Number.NaN;
    if (
      file.size !== undefined &&
      (!Number.isFinite(parsedSize) || parsedSize !== input.expectedSizeBytes)
    ) {
      throw new ValidationException(
        'Размер загруженного файла на Google Диске не соответствует заявленному',
        { actualSize: file.size, expectedSize: input.expectedSizeBytes },
        ErrorCodes.VALIDATION,
      );
    }

    const sizeBytes = Number.isFinite(parsedSize) ? parsedSize : input.expectedSizeBytes;
    const webViewLink = file.webViewLink || buildDriveFileUrl(file.id);

    return {
      provider: StorageProvider.GOOGLE_DRIVE,
      providerFileId: file.id,
      webViewLink,
      sizeBytes,
    };
  }

  /**
   * Идемпотентно отменяет незавершённую resumable-сессию Google Drive (`DELETE` на `uploadUrl`).
   * Ответы `404`, `410`, `499` и сетевые сбои игнорируются без выброса исключения.
   */
  public async abortResumableUpload(input: IAbortResumableUploadInput): Promise<void> {
    const uploadUrl = input.uploadUrl?.trim() ?? '';
    if (!isHttpsUrl(uploadUrl)) {
      return;
    }

    let accessToken: string;
    try {
      accessToken = await this.refreshAccessToken(input.credentials);
    } catch {
      this.logger.warn(
        'Не удалось обновить access_token при отмене resumable-сессии Google Диска',
        LOG_CONTEXT,
      );
      return;
    }

    let response: Response;
    try {
      response = await fetch(uploadUrl, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(ABORT_RESUMABLE_TIMEOUT_MS),
      });
    } catch {
      this.logger.warn(
        'Сетевая ошибка при отмене resumable-сессии Google Диска (игнорируется)',
        LOG_CONTEXT,
      );
      return;
    }

    if (
      response.ok ||
      response.status === 404 ||
      response.status === 410 ||
      response.status === 499
    ) {
      return;
    }

    this.logger.warn(
      `Неожиданный ответ Google Drive API при отмене resumable-сессии (HTTP ${response.status})`,
      LOG_CONTEXT,
    );
  }

  /** Удаляет файл с Google Диска; ответ `404` игнорируется идемпотентно. */
  public async deleteFile(providerFileId: string, credentials: IStorageCredentials): Promise<void> {
    const accessToken = await this.refreshAccessToken(credentials);
    const url = `${GOOGLE_DRIVE_FILES_ENDPOINT}/${encodeURIComponent(providerFileId)}`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(DELETE_FILE_TIMEOUT_MS),
      });
    } catch {
      this.logger.error('Сетевая ошибка при удалении файла с Google Диска', LOG_CONTEXT);
      throw new CustomException(
        'Не удалось удалить файл с Google Диска',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    if (response.status === 404 || response.ok) {
      return;
    }

    this.logger.error(
      `Ошибка Google Drive API при удалении файла (HTTP ${response.status})`,
      LOG_CONTEXT,
    );
    throw new CustomException(
      `Ошибка Google Диска при удалении файла (HTTP ${response.status})`,
      { status: response.status },
      ErrorCodes.STORAGE_PROVIDER_ERROR,
    );
  }

  /** Сбрасывает кэш папок указанной студии в `StorageFolderCacheProxy`. */
  public invalidateStudioCache(studioId: string): void {
    this.folderProxy.invalidatePrefix(`${studioId}:`);
  }

  /** Детерминированно очищает кэш прокси и временные структуры (принцип IV). */
  public dispose(): void {
    this.folderProxy.dispose();
  }

  private async resolveFolderLevel(
    levelKey: string,
    step: IPendingFolderStep,
  ): Promise<IStorageFolderMeta> {
    const previous = this.pendingSteps.get(levelKey);
    this.pendingSteps.set(levelKey, step);
    let promise: Promise<IStorageFolderMeta>;
    try {
      promise = this.folderProxy.resolveFolder(levelKey);
    } finally {
      if (previous !== undefined) {
        this.pendingSteps.set(levelKey, previous);
      } else {
        this.pendingSteps.delete(levelKey);
      }
    }
    return await promise;
  }

  private async resolveFolderStep(levelKey: string): Promise<IStorageFolderMeta> {
    const step = this.pendingSteps.get(levelKey);
    if (!step) {
      throw new CustomException(
        'Не переданы параметры для создания папки проекта',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    const accessToken = await step.getAccessToken();
    return this.findOrCreateFolder(accessToken, step.name, step.parentId);
  }

  private async findOrCreateFolder(
    accessToken: string,
    name: string,
    parentId: string | null,
  ): Promise<IStorageFolderMeta> {
    const queryParts = [
      `name = '${escapeDriveQueryValue(name)}'`,
      `mimeType = '${FOLDER_MIME_TYPE}'`,
      'trashed = false',
    ];
    if (parentId) {
      queryParts.push(`'${escapeDriveQueryValue(parentId)}' in parents`);
    }

    const searchParams = new URLSearchParams({
      q: queryParts.join(' and '),
      fields: 'files(id,name,webViewLink)',
      spaces: 'drive',
      pageSize: '1',
    });

    const listResult = await this.fetchJson<IGoogleDriveListResponse>(
      `${GOOGLE_DRIVE_FILES_ENDPOINT}?${searchParams.toString()}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
      },
      'поиск папки на Google Диске',
    );

    const existing = listResult.files?.[0];
    if (existing?.id) {
      return {
        folderId: existing.id,
        name: existing.name ?? name,
        webViewLink: existing.webViewLink || buildDriveFolderUrl(existing.id),
      };
    }

    const created = await this.fetchJson<IGoogleDriveFileItem>(
      `${GOOGLE_DRIVE_FILES_ENDPOINT}?fields=id,name,webViewLink`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify({
          name,
          mimeType: FOLDER_MIME_TYPE,
          ...(parentId ? { parents: [parentId] } : {}),
        }),
      },
      'создание папки на Google Диске',
    );

    if (!created.id) {
      throw new CustomException(
        'Google Диск не вернул идентификатор созданной папки',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    return {
      folderId: created.id,
      name: created.name ?? name,
      webViewLink: created.webViewLink || buildDriveFolderUrl(created.id),
    };
  }

  private async refreshAccessToken(credentials: IStorageCredentials): Promise<string> {
    const driveConfig = this.requireDriveConfig();
    if (!credentials.refreshToken) {
      throw new CustomException(
        'Облачное хранилище студии не подключено',
        null,
        ErrorCodes.STORAGE_NOT_CONNECTED,
      );
    }

    const body = new URLSearchParams({
      client_id: driveConfig.clientId,
      client_secret: driveConfig.clientSecret,
      refresh_token: credentials.refreshToken,
      grant_type: 'refresh_token',
    });

    const tokenData = await this.fetchJson<IGoogleTokenResponse>(
      GOOGLE_TOKEN_ENDPOINT,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      },
      'обновление OAuth2-токена',
    );

    if (!tokenData.access_token) {
      throw new CustomException(
        'Google OAuth2 не вернул access_token',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    return tokenData.access_token;
  }

  private requireDriveConfig(): IGoogleDriveConfig {
    if (!this.config.googleDrive) {
      throw new CustomException(
        'Google Drive OAuth2 не настроен на сервере',
        null,
        ErrorCodes.STORAGE_NOT_CONNECTED,
      );
    }
    return this.config.googleDrive;
  }

  private async fetchJson<T>(
    url: string,
    init: RequestInit,
    operation: string,
    timeoutMs = FETCH_JSON_TIMEOUT_MS,
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        signal: init.signal ?? AbortSignal.timeout(timeoutMs),
      });
    } catch {
      this.logger.error(`Сетевая ошибка Google API (${operation})`, LOG_CONTEXT);
      throw new CustomException(
        `Сетевая ошибка при обращении к Google Диску (${operation})`,
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    if (!response.ok) {
      this.logger.error(
        `Ошибка Google API (${operation}): HTTP ${response.status}`,
        LOG_CONTEXT,
      );
      throw new CustomException(
        `Ошибка Google Диска (${operation}): HTTP ${response.status}`,
        { status: response.status },
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    try {
      return (await response.json()) as T;
    } catch {
      this.logger.error(`Некорректный JSON от Google API (${operation})`, LOG_CONTEXT);
      throw new CustomException(
        `Некорректный ответ Google Диска (${operation})`,
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }
  }
}
