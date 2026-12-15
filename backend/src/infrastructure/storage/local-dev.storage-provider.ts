import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Inject, Injectable } from '@nestjs/common';

import { StorageProvider } from '@hlopushka/shared';

import { CustomException, ErrorCodes, NotFoundException } from '@/core/exceptions';
import {
  IStorageFolderMeta,
  IStorageFolderResolver,
  StorageFolderCacheProxy,
} from '@/core/patterns/proxy';

import { APP_CONFIG, AppConfig } from '@/config/app.config';

import {
  IEnsureProjectFolderInput,
  IStorageCredentials,
  IStorageProvider,
  IUploadedFileResult,
  IUploadFileInput,
} from './storage-provider.interface';

const DEV_STORAGE_DIR_NAME = 'hlopushka-dev-storage';
const DEFAULT_ROOT_FOLDER_NAME = 'Хлопушка';
const SAFE_FILE_ID_PATTERN = /^[0-9a-f-]{8,64}$/i;

interface IDevFileMetadata {
  readonly fileId: string;
  readonly folderId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

/** Содержимое и метаданные файла, сохранённого локальным dev-провайдером хранилища. */
export interface IDevStoredFile {
  readonly fileId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly buffer: Buffer;
}

function isEnoent(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  );
}

function buildFolderCacheKey(studioId: string, projectId: string, subfolder?: string): string {
  const normalizedSubfolder = subfolder?.trim() ?? '';
  return `${studioId}:${projectId}:${normalizedSubfolder}`;
}

/**
 * Локальный dev-адаптер хранилища вложений (когда Google Drive OAuth2 не настроен).
 *
 * - Хранит файлы во временной директории ОС (`os.tmpdir()/hlopushka-dev-storage/<uuid>.bin`),
 *   оставляя рабочий каталог git полностью чистым.
 * - Кэширует виртуальные папки проектов через `StorageFolderCacheProxy` (паттерн Proxy).
 * - Освобождает ресурсы кэша в `dispose()` (принцип IV).
 */
@Injectable()
export class LocalDevStorageProvider implements IStorageProvider {
  public readonly provider = StorageProvider.LOCAL_DEV;

  private readonly baseDir = path.join(os.tmpdir(), DEV_STORAGE_DIR_NAME);
  private readonly pendingInputs = new Map<string, IEnsureProjectFolderInput>();
  private readonly folderProxy: StorageFolderCacheProxy;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    const realResolver: IStorageFolderResolver = {
      resolveFolder: async (key: string) => this.resolveDevFolder(key),
      dispose: () => {
        this.pendingInputs.clear();
      },
    };
    this.folderProxy = new StorageFolderCacheProxy(realResolver);
  }

  /** Возвращает виртуальную папку проекта, кэшируя результат через `StorageFolderCacheProxy`. */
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

  /** Сохраняет файл и его JSON-метаданные в `os.tmpdir()/hlopushka-dev-storage`. */
  public async uploadFile(input: IUploadFileInput): Promise<IUploadedFileResult> {
    const fileId = randomUUID();
    const dataPath = this.resolveDataPath(fileId);
    const metaPath = this.resolveMetaPath(fileId);

    const metadata: IDevFileMetadata = {
      fileId,
      folderId: input.folderId,
      fileName: input.fileName,
      mimeType: input.mimeType || 'application/octet-stream',
      sizeBytes: input.buffer.length,
    };

    try {
      await fs.mkdir(this.baseDir, { recursive: true });
      await fs.writeFile(dataPath, input.buffer);
      await fs.writeFile(metaPath, JSON.stringify(metadata), 'utf8');
    } catch {
      await this.unlinkIfExists(dataPath);
      await this.unlinkIfExists(metaPath);
      throw new CustomException(
        'Не удалось сохранить файл в локальном dev-хранилище',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    return {
      provider: StorageProvider.LOCAL_DEV,
      providerFileId: fileId,
      webViewLink: `${this.config.publicApiUrl}/storage/dev-files/${fileId}`,
      sizeBytes: input.buffer.length,
    };
  }

  /** Читает ранее загруженный dev-файл с диска для выдачи по `GET /api/storage/dev-files/:fileId`. */
  public async readDevFile(fileId: string): Promise<IDevStoredFile> {
    if (!SAFE_FILE_ID_PATTERN.test(fileId)) {
      throw new NotFoundException('Файл не найден', fileId, ErrorCodes.ATTACHMENT_NOT_FOUND);
    }

    const dataPath = this.resolveDataPath(fileId);
    const metaPath = this.resolveMetaPath(fileId);

    try {
      const [rawMeta, buffer] = await Promise.all([
        fs.readFile(metaPath, 'utf8'),
        fs.readFile(dataPath),
      ]);
      const meta = JSON.parse(rawMeta) as IDevFileMetadata;
      return {
        fileId: meta.fileId,
        fileName: meta.fileName,
        mimeType: meta.mimeType,
        sizeBytes: buffer.length,
        buffer,
      };
    } catch (err: unknown) {
      if (isEnoent(err)) {
        throw new NotFoundException('Файл не найден', fileId, ErrorCodes.ATTACHMENT_NOT_FOUND);
      }
      throw new CustomException(
        'Не удалось прочитать файл из локального dev-хранилища',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }
  }

  /** Удаляет dev-файл и его метаданные с диска (ошибка `ENOENT` игнорируется идемпотентно). */
  public async deleteFile(
    providerFileId: string,
    _credentials?: IStorageCredentials,
  ): Promise<void> {
    if (!SAFE_FILE_ID_PATTERN.test(providerFileId)) {
      return;
    }

    await Promise.all([
      this.unlinkIfExists(this.resolveDataPath(providerFileId)),
      this.unlinkIfExists(this.resolveMetaPath(providerFileId)),
    ]);
  }

  /** Сбрасывает кэш папок указанной студии в `StorageFolderCacheProxy`. */
  public invalidateStudioCache(studioId: string): void {
    this.folderProxy.invalidatePrefix(`${studioId}:`);
  }

  /** Детерминированно очищает кэш прокси и временные структуры (принцип IV). */
  public dispose(): void {
    this.folderProxy.dispose();
  }

  private resolveDevFolder(cacheKey: string): IStorageFolderMeta {
    const input = this.pendingInputs.get(cacheKey);
    if (!input) {
      throw new CustomException(
        'Не переданы параметры для создания папки проекта',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    const segments = [
      input.credentials.rootFolderName?.trim() || DEFAULT_ROOT_FOLDER_NAME,
      input.studioName,
      input.projectTitle,
    ];
    const subfolder = input.subfolder?.trim();
    if (subfolder) {
      segments.push(subfolder);
    }

    return {
      folderId: `dev-folder:${cacheKey}`,
      name: segments.join(' / '),
    };
  }

  private resolveDataPath(fileId: string): string {
    return path.join(this.baseDir, `${fileId}.bin`);
  }

  private resolveMetaPath(fileId: string): string {
    return path.join(this.baseDir, `${fileId}.meta.json`);
  }

  private async unlinkIfExists(filePath: string): Promise<void> {
    try {
      await fs.unlink(filePath);
    } catch (err: unknown) {
      if (!isEnoent(err)) {
        throw new CustomException(
          'Не удалось удалить файл из локального dev-хранилища',
          null,
          ErrorCodes.STORAGE_PROVIDER_ERROR,
        );
      }
    }
  }
}
