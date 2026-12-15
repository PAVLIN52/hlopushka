import { StorageProvider } from '@hlopushka/shared';

import type { IStorageFolderMeta } from '@/core/patterns/proxy';

/** Расшифрованные учётные данные подключения облачного хранилища студии. */
export interface IStorageCredentials {
  readonly provider: StorageProvider;
  readonly refreshToken?: string;
  readonly rootFolderId?: string | null;
  readonly rootFolderName?: string | null;
  readonly accountEmail?: string | null;
}

/** Входные данные для гарантированного создания иерархии папок проекта в хранилище. */
export interface IEnsureProjectFolderInput {
  readonly studioId: string;
  readonly studioName: string;
  readonly projectId: string;
  readonly projectTitle: string;
  /** Необязательная подпапка внутри папки проекта, например «Материалы» или «Задачи». */
  readonly subfolder?: string;
  readonly credentials: IStorageCredentials;
}

/** Входные данные для загрузки файла в облачное хранилище. */
export interface IUploadFileInput {
  readonly folderId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly buffer: Buffer;
  readonly credentials: IStorageCredentials;
}

/** Результат успешной загрузки файла в хранилище. */
export interface IUploadedFileResult {
  readonly provider: StorageProvider;
  readonly providerFileId: string;
  readonly webViewLink: string;
  readonly sizeBytes: number;
}

/**
 * Контракт адаптера/стратегии облачного хранилища вложений (паттерн Adapter / Strategy, принцип V).
 *
 * Скрывает детали конкретной реализации (Google Drive API или локальный dev-провайдер)
 * и требует детерминированного освобождения ресурсов через `dispose()` (принцип IV).
 */
export interface IStorageProvider {
  /** Идентификатор провайдера хранилища. */
  readonly provider: StorageProvider;
  /** Находит или создаёт папку проекта (с кэшированием через `StorageFolderCacheProxy`). */
  ensureProjectFolder(input: IEnsureProjectFolderInput): Promise<IStorageFolderMeta>;
  /** Загружает файл в указанную папку и возвращает ссылку и метаданные. */
  uploadFile(input: IUploadFileInput): Promise<IUploadedFileResult>;
  /** Удаляет файл по идентификатору провайдера (404/ENOENT игнорируются идемпотентно). */
  deleteFile(providerFileId: string, credentials: IStorageCredentials): Promise<void>;
  /** Сбрасывает кэш папок для конкретной студии (например, при переподключении). */
  invalidateStudioCache(studioId: string): void;
  /** Детерминированно освобождает внутренние ресурсы и кэш (принцип IV). */
  dispose(): void;
}
