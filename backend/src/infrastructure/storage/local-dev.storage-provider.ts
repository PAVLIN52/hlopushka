import { randomUUID } from 'node:crypto';
import { createReadStream, promises as fs, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';

import { Inject, Injectable } from '@nestjs/common';

import { StorageProvider } from '@hlopushka/shared';

import {
  CustomException,
  ErrorCodes,
  NotFoundException,
  ValidationException,
} from '@/core/exceptions';
import {
  IStorageFolderMeta,
  IStorageFolderResolver,
  StorageFolderCacheProxy,
} from '@/core/patterns/proxy';

import { APP_CONFIG, AppConfig } from '@/config/app.config';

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

const DEV_STORAGE_DIR_NAME = 'hlopushka-dev-storage';
const DEFAULT_ROOT_FOLDER_NAME = 'Хлопушка';
const SAFE_FILE_ID_PATTERN = /^[0-9a-f-]{8,64}$/i;
const CONTENT_RANGE_PATTERN = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i;
const RESUMABLE_CHUNK_SIZE_BYTES = 16 * 1024 * 1024;
const RESUMABLE_SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const RESUMABLE_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const DEV_DIR_MODE = 0o700;
const DEV_FILE_MODE = 0o600;

/** Максимальное количество одновременных resumable-сессий локального dev-хранилища. */
export const MAX_ACTIVE_RESUMABLE_SESSIONS = 200;

/** Максимальный размер файла для буферизованного чтения в RAM через `readDevFile`. */
export const MAX_BUFFERED_DEV_FILE_BYTES = 50 * 1024 * 1024;

interface IDevFileMetadata {
  readonly fileId: string;
  readonly folderId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

interface ILocalResumableSession {
  readonly providerSessionId: string;
  readonly fileId: string;
  readonly tempPath: string;
  readonly folderId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly expectedSizeBytes: number;
  receivedBytes: number;
  completed: boolean;
  activeWriters: number;
  finalizing: boolean;
  readonly expiresAt: number;
}

interface IParsedContentRange {
  readonly start: number;
  readonly end: number;
  readonly total: number;
}

/** Содержимое и метаданные файла, сохранённого локальным dev-провайдером хранилища. */
export interface IDevStoredFile {
  readonly fileId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly buffer: Buffer;
}

/** Потоковое представление файла из локального dev-хранилища без буферизации в RAM. */
export interface IDevStoredFileStream {
  readonly stream: Readable;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

/** Результат записи чанка в resumable-сессию локального dev-хранилища. */
export interface ILocalDevChunkResult {
  readonly completed: boolean;
  readonly receivedBytes: number;
  readonly totalBytes: number;
  readonly providerFileId?: string;
}

function isEnoent(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  );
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

function buildFolderCacheKey(
  studioId: string,
  projectId: string,
  subfolder?: string,
  subfolderSegments?: readonly string[],
): string {
  const extraSegments = collectExtraSegments(subfolder, subfolderSegments);
  return `${studioId}:${projectId}:${extraSegments.join('/')}`;
}

function parseContentRange(rawHeader: string, expectedTotal: number): IParsedContentRange {
  const match = CONTENT_RANGE_PATTERN.exec(rawHeader.trim());
  if (!match) {
    throw new ValidationException(
      'Некорректный формат заголовка Content-Range',
      rawHeader,
      ErrorCodes.VALIDATION,
    );
  }

  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);

  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(total) ||
    start < 0 ||
    start > end ||
    end >= total ||
    total !== expectedTotal
  ) {
    throw new ValidationException(
      'Некорректный диапазон байтов в заголовке Content-Range',
      rawHeader,
      ErrorCodes.VALIDATION,
    );
  }

  return { start, end, total };
}

/**
 * Локальный dev-адаптер хранилища вложений (когда Google Drive OAuth2 не настроен).
 *
 * - Хранит файлы во временной директории ОС (`os.tmpdir()/hlopushka-dev-storage/<uuid>.bin`),
 *   оставляя рабочий каталог git полностью чистым.
 * - Поддерживает потоковую чанковую загрузку (`writeResumableChunk`) без буферизации всего файла в RAM.
 * - Кэширует виртуальные папки проектов через `StorageFolderCacheProxy` (паттерн Proxy).
 * - Освобождает ресурсы кэша и незавершённые временные файлы в `dispose()` (принцип IV).
 */
@Injectable()
export class LocalDevStorageProvider implements IStorageProvider {
  public readonly provider = StorageProvider.LOCAL_DEV;

  private readonly baseDir = path.join(os.tmpdir(), DEV_STORAGE_DIR_NAME);
  private readonly pendingInputs = new Map<string, IEnsureProjectFolderInput>();
  private readonly resumableSessions = new Map<string, ILocalResumableSession>();
  private readonly folderProxy: StorageFolderCacheProxy;
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    const realResolver: IStorageFolderResolver = {
      resolveFolder: async (key: string) => this.resolveDevFolder(key),
      dispose: () => {
        this.pendingInputs.clear();
      },
    };
    this.folderProxy = new StorageFolderCacheProxy(realResolver);
    this.sweepTimer = setInterval(() => {
      void this.sweepExpiredSessions();
    }, RESUMABLE_SWEEP_INTERVAL_MS);
    this.sweepTimer.unref();
  }

  /** Возвращает виртуальную папку проекта, кэшируя результат через `StorageFolderCacheProxy`. */
  public async ensureProjectFolder(input: IEnsureProjectFolderInput): Promise<IStorageFolderMeta> {
    const cacheKey = buildFolderCacheKey(
      input.studioId,
      input.projectId,
      input.subfolder,
      input.subfolderSegments,
    );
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
      await this.ensureBaseDir();
      await fs.writeFile(dataPath, input.buffer, { mode: DEV_FILE_MODE });
      await fs.writeFile(metaPath, JSON.stringify(metadata), {
        encoding: 'utf8',
        mode: DEV_FILE_MODE,
      });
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

  /**
   * Открывает локальную resumable-сессию: создаёт временный файл `partial-<id>.tmp`
   * и возвращает URL dev-эндпоинта для последовательной потоковой записи чанков.
   */
  public async initiateResumableUpload(
    input: IInitiateResumableUploadInput,
  ): Promise<IResumableUploadInitResult> {
    await this.sweepExpiredSessions();

    if (this.resumableSessions.size >= MAX_ACTIVE_RESUMABLE_SESSIONS) {
      throw new ValidationException(
        'Превышено максимальное количество активных сессий загрузки',
        { limit: MAX_ACTIVE_RESUMABLE_SESSIONS },
        ErrorCodes.VALIDATION,
      );
    }

    const providerSessionId = randomUUID();
    const fileId = randomUUID();
    const tempPath = path.join(this.baseDir, `partial-${providerSessionId}.tmp`);

    try {
      await this.ensureBaseDir();
      await fs.writeFile(tempPath, Buffer.alloc(0), { mode: DEV_FILE_MODE });
    } catch {
      await this.unlinkIfExists(tempPath);
      throw new CustomException(
        'Не удалось создать временный файл для resumable-загрузки',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    this.resumableSessions.set(providerSessionId, {
      providerSessionId,
      fileId,
      tempPath,
      folderId: input.folderId,
      fileName: input.fileName,
      mimeType: input.mimeType || 'application/octet-stream',
      expectedSizeBytes: input.sizeBytes,
      receivedBytes: 0,
      completed: false,
      activeWriters: 0,
      finalizing: false,
      expiresAt: Date.now() + RESUMABLE_SESSION_TTL_MS,
    });

    return {
      provider: StorageProvider.LOCAL_DEV,
      uploadUrl: `${this.config.publicApiUrl}/storage/dev-upload/${providerSessionId}`,
      directToProvider: false,
      chunkSizeBytes: RESUMABLE_CHUNK_SIZE_BYTES,
      providerSessionId,
    };
  }

  /**
   * Записывает очередной фрагмент данных в временный файл resumable-сессии строго
   * последовательно (`startOffset === session.receivedBytes`) и потоково,
   * без буферизации всего файла в оперативной памяти.
   */
  public async writeResumableChunk(
    providerSessionId: string,
    source: Readable | Buffer,
    contentRange?: string,
  ): Promise<ILocalDevChunkResult> {
    const session = await this.requireActiveResumableSession(providerSessionId);

    if (session.finalizing) {
      throw new ValidationException(
        'Сессия загрузки уже финализируется',
        providerSessionId,
        ErrorCodes.VALIDATION,
      );
    }

    if (session.activeWriters > 0) {
      throw new ValidationException(
        'В сессию загрузки уже выполняется запись другого фрагмента',
        providerSessionId,
        ErrorCodes.VALIDATION,
      );
    }

    if (session.completed) {
      throw new ValidationException(
        'Загрузка файла уже завершена',
        providerSessionId,
        ErrorCodes.VALIDATION,
      );
    }

    const parsedRange =
      contentRange && contentRange.trim().length > 0
        ? parseContentRange(contentRange, session.expectedSizeBytes)
        : null;
    const startOffset = parsedRange ? parsedRange.start : 0;

    if (startOffset !== session.receivedBytes) {
      throw new ValidationException(
        'Требуется последовательная загрузка чанков без пропусков и перекрытий',
        { startOffset, expectedOffset: session.receivedBytes },
        ErrorCodes.VALIDATION,
      );
    }

    const expectedChunkLength = parsedRange ? parsedRange.end - parsedRange.start + 1 : null;
    const maxAllowedBytes =
      expectedChunkLength !== null
        ? expectedChunkLength
        : session.expectedSizeBytes - startOffset;

    session.activeWriters += 1;
    try {
      let written = 0;
      const fileHandle = await fs.open(session.tempPath, 'r+');
      try {
        let writeOffset = startOffset;

        if (Buffer.isBuffer(source)) {
          if (source.length > maxAllowedBytes) {
            throw new ValidationException(
              'Размер загружаемого фрагмента превышает ожидаемый размер файла',
              { received: source.length, expected: maxAllowedBytes },
              ErrorCodes.VALIDATION,
            );
          }
          written += await this.writeBufferAt(fileHandle, source, writeOffset);
        } else {
          for await (const rawChunk of source) {
            const chunk = Buffer.isBuffer(rawChunk)
              ? rawChunk
              : Buffer.from(rawChunk as Uint8Array | string);
            if (written + chunk.length > maxAllowedBytes) {
              throw new ValidationException(
                'Размер загружаемого фрагмента превышает ожидаемый размер файла',
                { received: written + chunk.length, expected: maxAllowedBytes },
                ErrorCodes.VALIDATION,
              );
            }
            const delta = await this.writeBufferAt(fileHandle, chunk, writeOffset);
            writeOffset += delta;
            written += delta;
          }
        }
      } finally {
        await fileHandle.close();
      }

      if (expectedChunkLength !== null && written !== expectedChunkLength) {
        throw new ValidationException(
          'Размер переданного чанка не соответствует заголовку Content-Range',
          { written, expected: expectedChunkLength },
          ErrorCodes.VALIDATION,
        );
      }

      session.receivedBytes = startOffset + written;
      session.completed = session.receivedBytes >= session.expectedSizeBytes;

      return {
        completed: session.completed,
        receivedBytes: session.receivedBytes,
        totalBytes: session.expectedSizeBytes,
        ...(session.completed ? { providerFileId: session.fileId } : {}),
      };
    } finally {
      session.activeWriters -= 1;
    }
  }

  /**
   * Финализирует завершённую локальную resumable-сессию: переносит временный файл
   * в постоянное dev-хранилище, записывает JSON-метаданные и удаляет сессию из памяти.
   */
  public async verifyResumableUpload(
    input: IVerifyResumableUploadInput,
  ): Promise<IUploadedFileResult> {
    const providerSessionId = input.providerSessionId?.trim() ?? '';
    if (providerSessionId.length === 0) {
      throw new NotFoundException(
        'Сессия загрузки не найдена',
        input.providerSessionId ?? null,
        ErrorCodes.UPLOAD_SESSION_NOT_FOUND,
      );
    }

    const session = await this.requireActiveResumableSession(providerSessionId);

    if (session.finalizing || session.activeWriters > 0) {
      throw new ValidationException(
        'Сессия загрузки занята активной записью или уже финализируется',
        providerSessionId,
        ErrorCodes.VALIDATION,
      );
    }

    if (!session.completed) {
      throw new ValidationException(
        'Загрузка файла ещё не завершена',
        providerSessionId,
        ErrorCodes.VALIDATION,
      );
    }

    if (session.folderId !== input.expectedFolderId) {
      throw new ValidationException(
        'Загруженный файл не принадлежит целевой папке проекта',
        null,
        ErrorCodes.VALIDATION,
      );
    }

    if (session.receivedBytes !== input.expectedSizeBytes) {
      throw new ValidationException(
        'Размер загруженного файла не соответствует заявленному',
        { actualSize: session.receivedBytes, expectedSize: input.expectedSizeBytes },
        ErrorCodes.VALIDATION,
      );
    }

    const dataPath = this.resolveDataPath(session.fileId);
    const metaPath = this.resolveMetaPath(session.fileId);
    const metadata: IDevFileMetadata = {
      fileId: session.fileId,
      folderId: session.folderId,
      fileName: input.fileName || session.fileName,
      mimeType: input.mimeType || session.mimeType || 'application/octet-stream',
      sizeBytes: session.receivedBytes,
    };

    session.finalizing = true;
    try {
      await fs.rename(session.tempPath, dataPath);
      await fs.writeFile(metaPath, JSON.stringify(metadata), {
        encoding: 'utf8',
        mode: DEV_FILE_MODE,
      });
    } catch {
      session.finalizing = false;
      await this.unlinkIfExists(dataPath);
      await this.unlinkIfExists(metaPath);
      throw new CustomException(
        'Не удалось финализировать файл в локальном dev-хранилище',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    this.resumableSessions.delete(providerSessionId);

    return {
      provider: StorageProvider.LOCAL_DEV,
      providerFileId: session.fileId,
      webViewLink: `${this.config.publicApiUrl}/storage/dev-files/${session.fileId}`,
      sizeBytes: session.receivedBytes,
    };
  }

  /** Идемпотентно отменяет локальную resumable-сессию и удаляет временный файл с диска. */
  public async abortResumableUpload(input: IAbortResumableUploadInput): Promise<void> {
    const providerSessionId = input.providerSessionId?.trim() ?? '';
    if (providerSessionId.length === 0) {
      return;
    }

    const session = this.resumableSessions.get(providerSessionId);
    if (!session) {
      return;
    }

    this.resumableSessions.delete(providerSessionId);
    await this.unlinkIfExists(session.tempPath);
  }

  /**
   * Открывает поток чтения ранее загруженного dev-файла с диска без буферизации в RAM.
   * Возвращает `null`, если файл не найден или не является обычным файлом.
   */
  public async readDevFileStream(fileId: string): Promise<IDevStoredFileStream | null> {
    if (!SAFE_FILE_ID_PATTERN.test(fileId)) {
      return null;
    }

    const dataPath = this.resolveDataPath(fileId);
    const metaPath = this.resolveMetaPath(fileId);

    try {
      const [rawMeta, stat] = await Promise.all([
        fs.readFile(metaPath, 'utf8'),
        fs.lstat(dataPath),
      ]);
      if (!stat.isFile()) {
        return null;
      }

      const meta = JSON.parse(rawMeta) as IDevFileMetadata;
      return {
        stream: createReadStream(dataPath),
        fileName: meta.fileName,
        mimeType: meta.mimeType,
        sizeBytes: stat.size,
      };
    } catch (err: unknown) {
      if (isEnoent(err)) {
        return null;
      }
      throw new CustomException(
        'Не удалось прочитать файл из локального dev-хранилища',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }
  }

  /**
   * Читает ранее загруженный dev-файл в память (ограничено `MAX_BUFFERED_DEV_FILE_BYTES`).
   * Для больших файлов используйте `readDevFileStream`.
   */
  public async readDevFile(fileId: string): Promise<IDevStoredFile> {
    if (!SAFE_FILE_ID_PATTERN.test(fileId)) {
      throw new NotFoundException('Файл не найден', fileId, ErrorCodes.ATTACHMENT_NOT_FOUND);
    }

    const dataPath = this.resolveDataPath(fileId);
    const metaPath = this.resolveMetaPath(fileId);

    try {
      const stat = await fs.lstat(dataPath);
      if (!stat.isFile()) {
        throw new NotFoundException('Файл не найден', fileId, ErrorCodes.ATTACHMENT_NOT_FOUND);
      }
      if (stat.size > MAX_BUFFERED_DEV_FILE_BYTES) {
        throw new ValidationException(
          'Файл превышает лимит чтения в память; используйте потоковое чтение',
          { sizeBytes: stat.size, maxBytes: MAX_BUFFERED_DEV_FILE_BYTES },
          ErrorCodes.FILE_TOO_LARGE,
        );
      }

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
      if (err instanceof CustomException) {
        throw err;
      }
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

  /** Удаляет просроченные resumable-сессии из памяти и их временные `partial-*.tmp` файлы. */
  public async sweepExpiredSessions(now = Date.now()): Promise<number> {
    const expired: ILocalResumableSession[] = [];
    for (const [sessionId, session] of this.resumableSessions) {
      if (session.expiresAt <= now && session.activeWriters === 0 && !session.finalizing) {
        this.resumableSessions.delete(sessionId);
        expired.push(session);
      }
    }

    for (const session of expired) {
      try {
        await this.unlinkIfExists(session.tempPath);
      } catch {
        // Игнорируем сбой удаления временного файла при фоновой очистке.
      }
    }

    return expired.length;
  }

  /**
   * Детерминированно останавливает фоновый таймер очистки, очищает кэш прокси и удаляет
   * все незавершённые временные файлы resumable-сессий (принцип IV).
   */
  public dispose(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    this.folderProxy.dispose();
    for (const session of this.resumableSessions.values()) {
      try {
        rmSync(session.tempPath, { force: true });
      } catch {
        // Игнорируем ошибки удаления временных файлов при освобождении ресурсов.
      }
    }
    this.resumableSessions.clear();
  }

  private async ensureBaseDir(): Promise<void> {
    await fs.mkdir(this.baseDir, { recursive: true, mode: DEV_DIR_MODE });
    try {
      await fs.chmod(this.baseDir, DEV_DIR_MODE);
    } catch {
      // Best-effort: на некоторых ФС chmod может не поддерживаться.
    }
  }

  private async requireActiveResumableSession(
    providerSessionId: string,
  ): Promise<ILocalResumableSession> {
    const session = this.resumableSessions.get(providerSessionId);
    if (!session) {
      throw new NotFoundException(
        'Сессия загрузки не найдена',
        providerSessionId,
        ErrorCodes.UPLOAD_SESSION_NOT_FOUND,
      );
    }
    if (session.expiresAt <= Date.now()) {
      this.resumableSessions.delete(providerSessionId);
      await this.unlinkIfExists(session.tempPath);
      throw new ValidationException(
        'Срок действия сессии загрузки истёк',
        providerSessionId,
        ErrorCodes.UPLOAD_SESSION_EXPIRED,
      );
    }
    return session;
  }

  private async writeBufferAt(
    fileHandle: fs.FileHandle,
    buffer: Buffer,
    offset: number,
  ): Promise<number> {
    let totalWritten = 0;
    while (totalWritten < buffer.length) {
      const { bytesWritten } = await fileHandle.write(
        buffer,
        totalWritten,
        buffer.length - totalWritten,
        offset + totalWritten,
      );
      totalWritten += bytesWritten;
    }
    return totalWritten;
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
      ...collectExtraSegments(input.subfolder, input.subfolderSegments),
    ];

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
