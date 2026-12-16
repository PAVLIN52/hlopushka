import { randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';

import { Inject, Injectable } from '@nestjs/common';

import {
  GoogleAuthUrlDto,
  StorageProvider,
  StudioRole,
  StudioStorageStatusDto,
} from '@hlopushka/shared';

import {
  AccessDeniedException,
  ErrorCodes,
  NotFoundException,
  ValidationException,
} from '@/core/exceptions';
import { AppLogger } from '@/core/patterns/singleton';

import { APP_CONFIG, AppConfig } from '@/config/app.config';
import {
  GoogleDriveStorageProvider,
  IDevStoredFile,
  IDevStoredFileStream,
  ILocalDevChunkResult,
  IStorageCredentials,
  IStorageProvider,
  LocalDevStorageProvider,
  TokenCipher,
} from '@/infrastructure/storage';

import { StudiosService } from '@/modules/studios/studios.service';

import { StorageRepository } from './storage.repository';

/** Имя HttpOnly cookie для привязки Google OAuth2 `state` к браузерной сессии инициатора. */
export const GOOGLE_OAUTH_NONCE_COOKIE = 'hlopushka_google_oauth_nonce';
/** Путь действия cookie-nonce (ограничен callback-эндпоинтом Google OAuth2). */
export const GOOGLE_OAUTH_NONCE_COOKIE_PATH = '/api/storage/google/callback';
/** Срок жизни cookie-nonce в миллисекундах (10 минут, синхронно со сроком `state`). */
export const GOOGLE_OAUTH_NONCE_TTL_MS = 600_000;

/** Результат инициализации Google OAuth2 flow (ссылка редиректа и nonce для HttpOnly cookie). */
export interface IGoogleAuthFlow {
  readonly authUrl: string;
  readonly nonce: string;
}

/** Обработчик, вызываемый перед отключением или заменой облачного хранилища студии. */
export type BeforeStorageDisconnectListener = (studioId: string) => Promise<void>;

/** Результат выбора активного провайдера хранилища и учётных данных для студии. */
export interface IResolvedStorageProvider {
  readonly provider: IStorageProvider;
  readonly credentials: IStorageCredentials;
}

/**
 * Управление подключением облачного хранилища студии (Google Диск через OAuth2),
 * выбор активного провайдера и защищённое чтение локальных dev-файлов.
 */
@Injectable()
export class StorageService {
  private readonly beforeDisconnectListeners = new Set<BeforeStorageDisconnectListener>();

  constructor(
    private readonly repository: StorageRepository,
    private readonly cipher: TokenCipher,
    private readonly googleDrive: GoogleDriveStorageProvider,
    private readonly localDev: LocalDevStorageProvider,
    private readonly studios: StudiosService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Регистрирует обработчик, выполняемый перед удалением или заменой подключения студии
   * (например, для отмены активных resumable-сессий со старыми учётными данными).
   * Возвращает функцию отписки.
   */
  public registerBeforeDisconnectListener(
    listener: BeforeStorageDisconnectListener,
  ): () => void {
    this.beforeDisconnectListeners.add(listener);
    return () => {
      this.beforeDisconnectListeners.delete(listener);
    };
  }

  /** Возвращает текущий статус подключения облачного хранилища студии (без токенов). */
  public async getStatus(studioId: string): Promise<StudioStorageStatusDto> {
    const record = await this.repository.findByStudioId(studioId);
    const oauthConfigured = this.googleDrive.isConfigured();

    if (!record) {
      return {
        connected: false,
        provider: StorageProvider.LOCAL_DEV,
        accountEmail: null,
        rootFolderName: null,
        oauthConfigured,
        connectedAt: null,
      };
    }

    return {
      connected: true,
      provider: record.provider,
      accountEmail: record.accountEmail,
      rootFolderName: record.rootFolderName,
      oauthConfigured,
      connectedAt: record.createdAt.toISOString(),
    };
  }

  /**
   * Инициализирует Google OAuth2 авторизацию студии: генерирует случайный `nonce`,
   * подписывает `state` с `{ studioId, userId, nonce }` и возвращает `{ authUrl, nonce }`.
   *
   * @throws ValidationException `STORAGE_NOT_CONNECTED` — OAuth2 не настроен на сервере
   */
  public createGoogleAuthFlow(studioId: string, userId: string): IGoogleAuthFlow {
    if (!this.googleDrive.isConfigured()) {
      throw new ValidationException(
        'Google Drive OAuth2 не настроен на сервере',
        null,
        ErrorCodes.STORAGE_NOT_CONNECTED,
      );
    }

    const nonce = randomBytes(16).toString('hex');
    const state = this.cipher.signState({ studioId, userId, nonce });
    return {
      authUrl: this.googleDrive.buildAuthUrl(state),
      nonce,
    };
  }

  /**
   * Генерирует URL для запуска Google OAuth2 авторизации студии с подписанным `state`.
   *
   * @throws ValidationException `STORAGE_NOT_CONNECTED` — OAuth2 не настроен на сервере
   */
  public getGoogleAuthUrl(studioId: string, userId: string): GoogleAuthUrlDto {
    const { authUrl } = this.createGoogleAuthFlow(studioId, userId);
    return { authUrl };
  }

  /**
   * Обрабатывает callback Google OAuth2: проверяет cookie-nonce и одноразовую подпись `state`,
   * роль `HEAD` в БД (с атомарной проверкой при записи), обменивает `code`, шифрует `refresh_token`
   * с привязкой AAD к `studioId` и сохраняет подключение студии.
   * Возвращает URL редиректа во фронтенд.
   */
  public async handleGoogleCallback(
    code: string,
    state: string,
    nonceFromCookie?: string,
  ): Promise<string> {
    const trimmedCode = code?.trim();
    const trimmedState = state?.trim();
    const trimmedNonce = nonceFromCookie?.trim();

    if (!trimmedCode || !trimmedState) {
      throw new ValidationException(
        'Отсутствуют обязательные параметры Google OAuth2',
        null,
        ErrorCodes.VALIDATION,
      );
    }

    if (!trimmedNonce) {
      throw new ValidationException(
        'Отсутствует cookie-токен проверки OAuth-сессии',
        null,
        ErrorCodes.VALIDATION,
      );
    }

    const payload = this.cipher.verifyState(trimmedState, {
      consume: true,
      expectedNonce: trimmedNonce,
    });
    const studioId = payload.studioId?.trim();
    const userId = payload.userId?.trim();

    if (!studioId || !userId) {
      throw new ValidationException(
        'Некорректные данные OAuth-состояния',
        null,
        ErrorCodes.VALIDATION,
      );
    }

    const role = await this.studios.findRole(studioId, userId);
    if (role !== StudioRole.HEAD) {
      throw new AccessDeniedException(
        'Подключать облачное хранилище может только руководитель студии',
        { studioId, userId },
        ErrorCodes.ROLE_FORBIDDEN,
      );
    }

    const exchange = await this.googleDrive.exchangeAuthCode(trimmedCode);
    const encryptedRefreshToken = this.cipher.encrypt(
      exchange.refreshToken,
      this.buildTokenAad(studioId),
    );

    // Отменяем активные resumable-сессии со старыми учётными данными перед заменой подключения.
    await this.notifyBeforeDisconnectListeners(studioId);

    const saved = await this.repository.upsertConnectionIfHead({
      studioId,
      provider: StorageProvider.GOOGLE_DRIVE,
      encryptedRefreshToken,
      accountEmail: exchange.accountEmail,
      rootFolderId: exchange.rootFolderId,
      rootFolderName: exchange.rootFolderName,
      connectedById: userId,
    });

    if (!saved) {
      throw new AccessDeniedException(
        'Подключать облачное хранилище может только руководитель студии',
        { studioId, userId },
        ErrorCodes.ROLE_FORBIDDEN,
      );
    }

    this.googleDrive.invalidateStudioCache(studioId);
    this.localDev.invalidateStudioCache(studioId);

    const origin = this.config.frontendOrigin.replace(/\/+$/, '');
    return `${origin}/studios/${studioId}/integrations?google=connected`;
  }

  /** Отключает облачное хранилище студии, предварительно отменяя активные сессии, и сбрасывает кэш папок. */
  public async disconnect(studioId: string): Promise<void> {
    await this.notifyBeforeDisconnectListeners(studioId);
    await this.repository.deleteByStudioId(studioId);
    this.googleDrive.invalidateStudioCache(studioId);
    this.localDev.invalidateStudioCache(studioId);
  }

  /**
   * Выбирает активный провайдер хранилища для студии:
   * - `GoogleDriveStorageProvider`, если в БД есть подключение `GOOGLE_DRIVE` с токеном и OAuth2 настроен;
   * - иначе `LocalDevStorageProvider` (локальная разработка и e2e без Google Cloud).
   */
  public async resolveProviderForStudio(studioId: string): Promise<IResolvedStorageProvider> {
    const connection = await this.repository.findByStudioId(studioId);

    if (
      connection &&
      connection.provider === StorageProvider.GOOGLE_DRIVE &&
      connection.encryptedRefreshToken &&
      this.googleDrive.isConfigured()
    ) {
      const refreshToken = this.cipher.decrypt(
        connection.encryptedRefreshToken,
        this.buildTokenAad(studioId),
      );
      return {
        provider: this.googleDrive,
        credentials: {
          provider: StorageProvider.GOOGLE_DRIVE,
          refreshToken,
          rootFolderId: connection.rootFolderId,
          rootFolderName: connection.rootFolderName,
          accountEmail: connection.accountEmail,
        },
      };
    }

    return {
      provider: this.localDev,
      credentials: {
        provider: StorageProvider.LOCAL_DEV,
      },
    };
  }

  /**
   * Читает локальный dev-файл после проверки прав пользователя на проект вложения.
   *
   * @throws AccessDeniedException `PROJECT_ACCESS_DENIED` — пользователь не имеет доступа к файлу
   * @throws NotFoundException `ATTACHMENT_NOT_FOUND` — файл отсутствует на диске
   */
  public async readDevFileForUser(fileId: string, userId: string): Promise<IDevStoredFile> {
    const hasAccess = await this.repository.findDevFileAccess(fileId, userId);
    if (!hasAccess) {
      throw new AccessDeniedException(
        'Нет доступа к файлу',
        fileId,
        ErrorCodes.PROJECT_ACCESS_DENIED,
      );
    }

    const file = await this.localDev.readDevFile(fileId);
    if (!file) {
      throw new NotFoundException('Файл не найден', fileId, ErrorCodes.ATTACHMENT_NOT_FOUND);
    }
    return file;
  }

  /**
   * Открывает поток чтения локального dev-файла после проверки прав пользователя на проект вложения.
   *
   * @throws AccessDeniedException `PROJECT_ACCESS_DENIED` — пользователь не имеет доступа к файлу
   * @throws NotFoundException `ATTACHMENT_NOT_FOUND` — файл отсутствует на диске
   */
  public async readDevFileStreamForUser(
    fileId: string,
    userId: string,
  ): Promise<IDevStoredFileStream> {
    const hasAccess = await this.repository.findDevFileAccess(fileId, userId);
    if (!hasAccess) {
      throw new AccessDeniedException(
        'Нет доступа к файлу',
        fileId,
        ErrorCodes.PROJECT_ACCESS_DENIED,
      );
    }

    const file = await this.localDev.readDevFileStream(fileId);
    if (!file) {
      throw new NotFoundException('Файл не найден', fileId, ErrorCodes.ATTACHMENT_NOT_FOUND);
    }
    return file;
  }

  /** Записывает очередной чанк локальной resumable-загрузки в `LocalDevStorageProvider`. */
  public async writeDevUploadChunk(
    providerSessionId: string,
    source: Readable | Buffer,
    contentRange?: string,
  ): Promise<ILocalDevChunkResult> {
    return this.localDev.writeResumableChunk(providerSessionId, source, contentRange);
  }

  private buildTokenAad(studioId: string): string {
    return `studio-storage:${studioId}`;
  }

  private async notifyBeforeDisconnectListeners(studioId: string): Promise<void> {
    if (this.beforeDisconnectListeners.size === 0) {
      return;
    }

    await Promise.all(
      [...this.beforeDisconnectListeners].map(async (listener) => {
        try {
          await listener(studioId);
        } catch (error: unknown) {
          AppLogger.getInstance().warn(
            `Ошибка обработчика перед отключением хранилища студии ${studioId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
            StorageService.name,
          );
        }
      }),
    );
  }
}
