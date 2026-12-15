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
  /**
   * Дополнительные вложенные сегменты папок (например `['День 1', 'Камера A']`)
   * для сохранения иерархии при загрузке целой папки.
   */
  readonly subfolderSegments?: readonly string[];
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

/** Входные данные для открытия resumable-сессии прямой чанковой загрузки файла. */
export interface IInitiateResumableUploadInput {
  readonly folderId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  /** Origin браузера для заголовка CORS на прямой upload URL Google Диска. */
  readonly clientOrigin: string;
  readonly credentials: IStorageCredentials;
}

/** Результат открытия resumable-сессии в провайдере хранилища. */
export interface IResumableUploadInitResult {
  readonly provider: StorageProvider;
  /** URL для прямой отправки чанков (`PUT`) из браузера. */
  readonly uploadUrl: string;
  /** `true` — браузер шлёт чанки напрямую в облако; `false` — через dev-эндпоинт сервера. */
  readonly directToProvider: boolean;
  /** Рекомендуемый размер одного чанка в байтах (кратен 256 КиБ). */
  readonly chunkSizeBytes: number;
  /** Внутренний идентификатор сессии провайдера (используется `LocalDevStorageProvider`). */
  readonly providerSessionId?: string;
}

/** Входные данные для верификации и финализации файла после завершения resumable-загрузки. */
export interface IVerifyResumableUploadInput {
  readonly expectedFolderId: string;
  readonly expectedSizeBytes: number;
  readonly fileName: string;
  readonly mimeType: string;
  readonly providerFileId?: string;
  readonly providerSessionId?: string;
  readonly credentials: IStorageCredentials;
}

/** Входные данные для отмены незавершённой resumable-сессии. */
export interface IAbortResumableUploadInput {
  readonly uploadUrl: string;
  readonly providerSessionId?: string;
  readonly credentials: IStorageCredentials;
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
  /** Открывает resumable-сессию для прямой чанковой загрузки файла. */
  initiateResumableUpload(input: IInitiateResumableUploadInput): Promise<IResumableUploadInitResult>;
  /** Верифицирует загруженный через resumable-сессию файл и возвращает итоговые метаданные. */
  verifyResumableUpload(input: IVerifyResumableUploadInput): Promise<IUploadedFileResult>;
  /** Отменяет незавершённую resumable-сессию и очищает временные ресурсы (идемпотентно). */
  abortResumableUpload(input: IAbortResumableUploadInput): Promise<void>;
  /** Удаляет файл по идентификатору провайдера (404/ENOENT игнорируются идемпотентно). */
  deleteFile(providerFileId: string, credentials: IStorageCredentials): Promise<void>;
  /** Сбрасывает кэш папок для конкретной студии (например, при переподключении). */
  invalidateStudioCache(studioId: string): void;
  /** Детерминированно освобождает внутренние ресурсы и кэш (принцип IV). */
  dispose(): void;
}
