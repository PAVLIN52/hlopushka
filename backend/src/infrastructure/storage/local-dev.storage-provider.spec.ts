import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';

import { StorageProvider } from '@hlopushka/shared';

import { ErrorCodes, ValidationException } from '@/core/exceptions';

import { loadConfig } from '@/config/app.config';

import {
  LocalDevStorageProvider,
  MAX_ACTIVE_RESUMABLE_SESSIONS,
  MAX_BUFFERED_DEV_FILE_BYTES,
} from './local-dev.storage-provider';
import { IStorageCredentials } from './storage-provider.interface';

const TEST_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: 'postgresql://hlopushka:hlopushka@localhost:5432/hlopushka',
  JWT_ACCESS_SECRET: 'access-secret-for-local-dev-spec-0123456',
  JWT_REFRESH_SECRET: 'refresh-secret-for-local-dev-spec-012345',
};

async function collectStream(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

describe('LocalDevStorageProvider — безопасность и потоковое чтение', () => {
  const config = loadConfig(TEST_ENV);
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
    jest.restoreAllMocks();
    for (const fileId of createdFiles.splice(0)) {
      await provider.deleteFile(fileId, devCredentials);
    }
    provider.dispose();
  });

  it('readDevFileStream() возвращает поток без буферизации в RAM и null для отсутствующих/невалидных ID', async () => {
    const content = Buffer.from('Потоковое содержимое видеофайла 🎬', 'utf8');
    const uploaded = await provider.uploadFile({
      folderId: 'dev-folder:s1:p1',
      fileName: 'stream-test.mov',
      mimeType: 'video/quicktime',
      buffer: content,
      credentials: devCredentials,
    });
    createdFiles.push(uploaded.providerFileId);

    const fileStream = await provider.readDevFileStream(uploaded.providerFileId);
    expect(fileStream).not.toBeNull();
    expect(fileStream!.fileName).toBe('stream-test.mov');
    expect(fileStream!.mimeType).toBe('video/quicktime');
    expect(fileStream!.sizeBytes).toBe(content.length);

    const streamedBytes = await collectStream(fileStream!.stream);
    expect(streamedBytes.equals(content)).toBe(true);

    // Несуществующий и path-traversal ID → null
    await expect(
      provider.readDevFileStream('00000000-0000-4000-8000-000000000000'),
    ).resolves.toBeNull();
    await expect(provider.readDevFileStream('../etc/passwd')).resolves.toBeNull();
  });

  it('readDevFile() отклоняет файлы больше 50 MiB до чтения в память (HIGH #2)', async () => {
    const uploaded = await provider.uploadFile({
      folderId: 'dev-folder:s1:p1',
      fileName: 'huge.mov',
      mimeType: 'video/quicktime',
      buffer: Buffer.from('tiny-placeholder', 'utf8'),
      credentials: devCredentials,
    });
    createdFiles.push(uploaded.providerFileId);

    jest.spyOn(fs, 'lstat').mockResolvedValueOnce({
      isFile: () => true,
      size: MAX_BUFFERED_DEV_FILE_BYTES + 1,
    } as unknown as Awaited<ReturnType<typeof fs.lstat>>);

    await expect(provider.readDevFile(uploaded.providerFileId)).rejects.toMatchObject({
      code: ErrorCodes.FILE_TOO_LARGE,
    });
  });

  it('создаёт каталог с правами 0700 и файлы с правами 0600 (LOW #50)', async () => {
    const uploaded = await provider.uploadFile({
      folderId: 'dev-folder:s1:p1',
      fileName: 'perms.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('secret-dev-file', 'utf8'),
      credentials: devCredentials,
    });
    createdFiles.push(uploaded.providerFileId);

    const baseDir = path.join(os.tmpdir(), 'hlopushka-dev-storage');
    const dirStat = await fs.stat(baseDir);
    const dataStat = await fs.stat(path.join(baseDir, `${uploaded.providerFileId}.bin`));
    const metaStat = await fs.stat(path.join(baseDir, `${uploaded.providerFileId}.meta.json`));

    expect(dirStat.mode & 0o777).toBe(0o700);
    expect(dataStat.mode & 0o777).toBe(0o600);
    expect(metaStat.mode & 0o777).toBe(0o600);
  });

  it('требует строго последовательную загрузку чанков и блокирует sparse-file атаку 1 байтом (MEDIUM #15)', async () => {
    const session = await provider.initiateResumableUpload({
      folderId: 'dev-folder:s1:p1',
      fileName: 'sparse-attack.bin',
      mimeType: 'application/octet-stream',
      sizeBytes: 10,
      clientOrigin: 'http://localhost:3000',
      credentials: devCredentials,
    });

    // Попытка записать последний байт 9-9/10 с пропуском 0..8 → ValidationException
    await expect(
      provider.writeResumableChunk(session.providerSessionId!, Buffer.from('x'), 'bytes 9-9/10'),
    ).rejects.toThrow(ValidationException);

    // Корректный первый чанк 0-4/10
    const first = await provider.writeResumableChunk(
      session.providerSessionId!,
      Buffer.from('01234'),
      'bytes 0-4/10',
    );
    expect(first).toEqual({ completed: false, receivedBytes: 5, totalBytes: 10 });

    // Попытка перекрытия (0-4/10) или пропуска (6-9/10) → ValidationException
    await expect(
      provider.writeResumableChunk(
        session.providerSessionId!,
        Buffer.from('01234'),
        'bytes 0-4/10',
      ),
    ).rejects.toThrow(ValidationException);
    await expect(
      provider.writeResumableChunk(session.providerSessionId!, Buffer.from('6789'), 'bytes 6-9/10'),
    ).rejects.toThrow(ValidationException);
  });

  it('блокирует гонку между активной записью чанка и финализацией verifyResumableUpload (LOW #52)', async () => {
    const session = await provider.initiateResumableUpload({
      folderId: 'dev-folder:s1:p1',
      fileName: 'race.bin',
      mimeType: 'application/octet-stream',
      sizeBytes: 10,
      clientOrigin: 'http://localhost:3000',
      credentials: devCredentials,
    });

    // 1. Активный писатель (activeWriters > 0) блокирует verifyResumableUpload и параллельный чанк.
    const slowStream = new PassThrough();
    const writePromise = provider.writeResumableChunk(
      session.providerSessionId!,
      slowStream,
      'bytes 0-9/10',
    );

    slowStream.write(Buffer.from('01234'));
    // Даём циклу событий войти в writeResumableChunk (activeWriters === 1).
    await new Promise((resolve) => setImmediate(resolve));

    await expect(
      provider.verifyResumableUpload({
        expectedFolderId: 'dev-folder:s1:p1',
        expectedSizeBytes: 10,
        fileName: 'race.bin',
        mimeType: 'application/octet-stream',
        providerSessionId: session.providerSessionId,
        credentials: devCredentials,
      }),
    ).rejects.toThrow(ValidationException);

    await expect(
      provider.writeResumableChunk(session.providerSessionId!, Buffer.from('56789'), 'bytes 5-9/10'),
    ).rejects.toThrow(ValidationException);

    slowStream.end(Buffer.from('56789'));
    await expect(writePromise).resolves.toMatchObject({ completed: true, receivedBytes: 10 });

    // 2. Во время финализации (finalizing = true) writeResumableChunk отклоняется.
    const realRename = fs.rename.bind(fs);
    let releaseRename!: () => void;
    const renameEntered = new Promise<void>((resolve) => {
      jest.spyOn(fs, 'rename').mockImplementationOnce(async (oldPath, newPath) => {
        resolve();
        await new Promise<void>((r) => {
          releaseRename = r;
        });
        return realRename(oldPath, newPath);
      });
    });

    const verifyPromise = provider.verifyResumableUpload({
      expectedFolderId: 'dev-folder:s1:p1',
      expectedSizeBytes: 10,
      fileName: 'race.bin',
      mimeType: 'application/octet-stream',
      providerSessionId: session.providerSessionId,
      credentials: devCredentials,
    });

    await renameEntered;

    await expect(
      provider.writeResumableChunk(session.providerSessionId!, Buffer.from('x')),
    ).rejects.toThrow(ValidationException);

    releaseRename();
    const verified = await verifyPromise;
    createdFiles.push(verified.providerFileId);
    expect(verified.sizeBytes).toBe(10);
  });

  it('ограничивает число активных сессий (MAX_ACTIVE_RESUMABLE_SESSIONS) и очищает просроченные tmp-файлы (MEDIUM #28, LOW #51)', async () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const createdTempPaths: string[] = [];

    for (let i = 0; i < MAX_ACTIVE_RESUMABLE_SESSIONS; i += 1) {
      const session = await provider.initiateResumableUpload({
        folderId: 'dev-folder:s1:p1',
        fileName: `file-${i}.bin`,
        mimeType: 'application/octet-stream',
        sizeBytes: 16,
        clientOrigin: 'http://localhost:3000',
        credentials: devCredentials,
      });
      createdTempPaths.push(
        path.join(os.tmpdir(), 'hlopushka-dev-storage', `partial-${session.providerSessionId}.tmp`),
      );
    }

    // 201-я сессия отклоняется при достижении лимита.
    await expect(
      provider.initiateResumableUpload({
        folderId: 'dev-folder:s1:p1',
        fileName: 'overflow.bin',
        mimeType: 'application/octet-stream',
        sizeBytes: 16,
        clientOrigin: 'http://localhost:3000',
        credentials: devCredentials,
      }),
    ).rejects.toThrow(ValidationException);

    // Сдвигаем время за TTL сессий (> 2 часа) — следующая инициация очистит просроченные сессии и их tmp-файлы.
    nowSpy.mockReturnValue(1_000_000 + 3 * 60 * 60 * 1000);

    const freshSession = await provider.initiateResumableUpload({
      folderId: 'dev-folder:s1:p1',
      fileName: 'after-sweep.bin',
      mimeType: 'application/octet-stream',
      sizeBytes: 16,
      clientOrigin: 'http://localhost:3000',
      credentials: devCredentials,
    });
    expect(freshSession.providerSessionId).toBeDefined();

    for (const tempPath of createdTempPaths) {
      expect(existsSync(tempPath)).toBe(false);
    }
  });
});
