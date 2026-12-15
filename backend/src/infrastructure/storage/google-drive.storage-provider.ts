import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import { StorageProvider } from '@hlopushka/shared';

import { CustomException, ErrorCodes } from '@/core/exceptions';
import {
  IStorageFolderMeta,
  IStorageFolderResolver,
  StorageFolderCacheProxy,
} from '@/core/patterns/proxy';
import { AppLogger } from '@/core/patterns/singleton';

import { APP_CONFIG, AppConfig, IGoogleDriveConfig } from '@/config/app.config';

import {
  IEnsureProjectFolderInput,
  IStorageCredentials,
  IStorageProvider,
  IUploadedFileResult,
  IUploadFileInput,
} from './storage-provider.interface';

const LOG_CONTEXT = 'GoogleDriveStorage';
const DEFAULT_ROOT_FOLDER_NAME = 'Хлопушка';
const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';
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
  webViewLink?: string;
  size?: string;
}

interface IGoogleDriveListResponse {
  files?: IGoogleDriveFileItem[];
}

function escapeDriveQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function sanitizeHeaderValue(value: string): string {
  const cleaned = value.replace(/[\r\n]+/g, '').trim();
  return cleaned.length > 0 ? cleaned : 'application/octet-stream';
}

function buildFolderCacheKey(studioId: string, projectId: string, subfolder?: string): string {
  const normalizedSubfolder = subfolder?.trim() ?? '';
  return `${studioId}:${projectId}:${normalizedSubfolder}`;
}

/**
 * Инфраструктурный адаптер Google Drive API v3 на базе нативного `fetch`.
 *
 * - Реализует `IStorageProvider` (паттерн Adapter / Strategy, принцип V).
 * - Кэширует `folderId` иерархии `Хлопушка / <Студия> / <Проект> / <Подпапка>`
 *   через `StorageFolderCacheProxy` (паттерн Proxy).
 * - Освобождает внутренние ресурсы кэша в `dispose()` (принцип IV).
 * - Никогда не записывает `refresh_token`, `access_token` или `client_secret` в логи и ошибки.
 */
@Injectable()
export class GoogleDriveStorageProvider implements IStorageProvider {
  public readonly provider = StorageProvider.GOOGLE_DRIVE;

  private readonly logger = AppLogger.getInstance();
  private readonly pendingInputs = new Map<string, IEnsureProjectFolderInput>();
  private readonly folderProxy: StorageFolderCacheProxy;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    const realResolver: IStorageFolderResolver = {
      resolveFolder: (key: string) => this.resolveProjectFolderChain(key),
      dispose: () => {
        this.pendingInputs.clear();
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
   * Находит или создаёт цепочку папок `Хлопушка / <studioName> / <projectTitle> / <subfolder>`,
   * кэшируя итоговую папку в `StorageFolderCacheProxy`.
   */
  public async ensureProjectFolder(input: IEnsureProjectFolderInput): Promise<IStorageFolderMeta> {
    const cacheKey = buildFolderCacheKey(input.studioId, input.projectId, input.subfolder);
    this.pendingInputs.set(cacheKey, input);
    try {
      return await this.folderProxy.resolveFolder(cacheKey);
    } finally {
      if (this.pendingInputs.get(cacheKey) === input) {
        this.pendingInputs.delete(cacheKey);
      }
    }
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
        `Content-Type: ${sanitizeHeaderValue(input.mimeType)}\r\n\r\n`,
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
    const webViewLink =
      uploaded.webViewLink || `https://drive.google.com/file/d/${encodeURIComponent(uploaded.id)}/view`;

    return {
      provider: StorageProvider.GOOGLE_DRIVE,
      providerFileId: uploaded.id,
      webViewLink,
      sizeBytes,
    };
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

  private async resolveProjectFolderChain(cacheKey: string): Promise<IStorageFolderMeta> {
    const input = this.pendingInputs.get(cacheKey);
    if (!input) {
      throw new CustomException(
        'Не переданы параметры для создания папки проекта',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    const accessToken = await this.refreshAccessToken(input.credentials);
    let currentFolder: IStorageFolderMeta;

    if (input.credentials.rootFolderId) {
      currentFolder = {
        folderId: input.credentials.rootFolderId,
        name: input.credentials.rootFolderName?.trim() || DEFAULT_ROOT_FOLDER_NAME,
      };
    } else {
      currentFolder = await this.findOrCreateFolder(
        accessToken,
        input.credentials.rootFolderName?.trim() || DEFAULT_ROOT_FOLDER_NAME,
        null,
      );
    }

    currentFolder = await this.findOrCreateFolder(
      accessToken,
      input.studioName,
      currentFolder.folderId,
    );
    currentFolder = await this.findOrCreateFolder(
      accessToken,
      input.projectTitle,
      currentFolder.folderId,
    );

    const subfolder = input.subfolder?.trim();
    if (subfolder) {
      currentFolder = await this.findOrCreateFolder(accessToken, subfolder, currentFolder.folderId);
    }

    return currentFolder;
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
        ...(existing.webViewLink ? { webViewLink: existing.webViewLink } : {}),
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
      ...(created.webViewLink ? { webViewLink: created.webViewLink } : {}),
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

  private async fetchJson<T>(url: string, init: RequestInit, operation: string): Promise<T> {
    let response: Response;
    try {
      response = await fetch(url, init);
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
