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

import { APP_CONFIG, AppConfig } from '@/config/app.config';
import {
  GoogleDriveStorageProvider,
  IDevStoredFile,
  ILocalDevChunkResult,
  IStorageCredentials,
  IStorageProvider,
  LocalDevStorageProvider,
  TokenCipher,
} from '@/infrastructure/storage';

import { StudiosService } from '@/modules/studios/studios.service';

import { StorageRepository } from './storage.repository';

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
  constructor(
    private readonly repository: StorageRepository,
    private readonly cipher: TokenCipher,
    private readonly googleDrive: GoogleDriveStorageProvider,
    private readonly localDev: LocalDevStorageProvider,
    private readonly studios: StudiosService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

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
   * Генерирует URL для запуска Google OAuth2 авторизации студии с подписанным `state`.
   *
   * @throws ValidationException `STORAGE_NOT_CONNECTED` — OAuth2 не настроен на сервере
   */
  public getGoogleAuthUrl(studioId: string, userId: string): GoogleAuthUrlDto {
    if (!this.googleDrive.isConfigured()) {
      throw new ValidationException(
        'Google Drive OAuth2 не настроен на сервере',
        null,
        ErrorCodes.STORAGE_NOT_CONNECTED,
      );
    }

    const state = this.cipher.signState({ studioId, userId });
    return {
      authUrl: this.googleDrive.buildAuthUrl(state),
    };
  }

  /**
   * Обрабатывает callback Google OAuth2: проверяет подпись `state`, роль `HEAD` в БД,
   * обменивает `code`, шифрует `refresh_token` и сохраняет подключение студии.
   * Возвращает URL редиректа во фронтенд.
   */
  public async handleGoogleCallback(code: string, state: string): Promise<string> {
    const trimmedCode = code?.trim();
    const trimmedState = state?.trim();

    if (!trimmedCode || !trimmedState) {
      throw new ValidationException(
        'Отсутствуют обязательные параметры Google OAuth2',
        null,
        ErrorCodes.VALIDATION,
      );
    }

    const payload = this.cipher.verifyState(trimmedState);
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
    const encryptedRefreshToken = this.cipher.encrypt(exchange.refreshToken);

    await this.repository.upsertConnection({
      studioId,
      provider: StorageProvider.GOOGLE_DRIVE,
      encryptedRefreshToken,
      accountEmail: exchange.accountEmail,
      rootFolderId: exchange.rootFolderId,
      rootFolderName: exchange.rootFolderName,
      connectedById: userId,
    });

    this.googleDrive.invalidateStudioCache(studioId);

    const origin = this.config.frontendOrigin.replace(/\/+$/, '');
    return `${origin}/studios/${studioId}/integrations?google=connected`;
  }

  /** Отключает облачное хранилище студии и сбрасывает кэш папок провайдеров. */
  public async disconnect(studioId: string): Promise<void> {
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
      const refreshToken = this.cipher.decrypt(connection.encryptedRefreshToken);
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

  /** Записывает очередной чанк локальной resumable-загрузки в `LocalDevStorageProvider`. */
  public async writeDevUploadChunk(
    providerSessionId: string,
    source: Readable | Buffer,
    contentRange?: string,
  ): Promise<ILocalDevChunkResult> {
    return this.localDev.writeResumableChunk(providerSessionId, source, contentRange);
  }
}
