import { StorageProvider } from '@hlopushka/shared';

import { ValidationException } from '@/core/exceptions';

import { loadConfig } from '@/config/app.config';

import { GoogleDriveStorageProvider } from './google-drive.storage-provider';
import { IStorageCredentials } from './storage-provider.interface';

const GOOGLE_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: 'postgresql://hlopushka:hlopushka@localhost:5432/hlopushka',
  JWT_ACCESS_SECRET: 'access-secret-for-gdrive-spec-0123456789',
  JWT_REFRESH_SECRET: 'refresh-secret-for-gdrive-spec-012345678',
  APP_ENCRYPTION_KEY: 'gdrive-spec-encryption-key-0123456789abcdef',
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

describe('GoogleDriveStorageProvider — валидация verifyResumableUpload и таймауты fetch', () => {
  const credentials: IStorageCredentials = {
    provider: StorageProvider.GOOGLE_DRIVE,
    refreshToken: 'refresh-token-gdrive-spec',
    rootFolderId: 'root-dir',
    rootFolderName: 'Хлопушка',
    accountEmail: 'head@studio.local',
  };

  let provider: GoogleDriveStorageProvider;
  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    provider = new GoogleDriveStorageProvider(loadConfig(GOOGLE_ENV));
    fetchSpy = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    provider.dispose();
    jest.restoreAllMocks();
  });

  describe('verifyResumableUpload (MEDIUM #14)', () => {
    it('запрашивает mimeType в fields и отклоняет привязку Google Drive папки как файла', async () => {
      fetchSpy
        .mockResolvedValueOnce(jsonResponse({ access_token: 'access-1' }))
        .mockResolvedValueOnce(
          jsonResponse({
            id: 'folder-id-123',
            name: 'take-1.mp4',
            mimeType: 'application/vnd.google-apps.folder',
            parents: ['materials-dir'],
            trashed: false,
          }),
        );

      await expect(
        provider.verifyResumableUpload({
          expectedFolderId: 'materials-dir',
          expectedSizeBytes: 1024,
          fileName: 'take-1.mp4',
          mimeType: 'video/mp4',
          providerFileId: 'folder-id-123',
          credentials,
        }),
      ).rejects.toThrow(ValidationException);

      const [verifyUrl] = fetchSpy.mock.calls[1] as [string, RequestInit];
      expect(verifyUrl).toBe(
        'https://www.googleapis.com/drive/v3/files/folder-id-123?fields=id,name,size,mimeType,parents,trashed,webViewLink',
      );
    });

    it('отклоняет файл при несовпадении size с expectedSizeBytes', async () => {
      fetchSpy
        .mockResolvedValueOnce(jsonResponse({ access_token: 'access-2' }))
        .mockResolvedValueOnce(
          jsonResponse({
            id: 'file-size-mismatch',
            name: 'clip.mp4',
            mimeType: 'video/mp4',
            size: '999999',
            parents: ['materials-dir'],
            trashed: false,
          }),
        );

      await expect(
        provider.verifyResumableUpload({
          expectedFolderId: 'materials-dir',
          expectedSizeBytes: 2048,
          fileName: 'clip.mp4',
          mimeType: 'video/mp4',
          providerFileId: 'file-size-mismatch',
          credentials,
        }),
      ).rejects.toThrow(ValidationException);
    });

    it('отклоняет файл при несовпадении name с ожидаемым fileName', async () => {
      fetchSpy
        .mockResolvedValueOnce(jsonResponse({ access_token: 'access-3' }))
        .mockResolvedValueOnce(
          jsonResponse({
            id: 'file-name-mismatch',
            name: 'other-secret-document.pdf',
            mimeType: 'application/pdf',
            size: '2048',
            parents: ['materials-dir'],
            trashed: false,
          }),
        );

      await expect(
        provider.verifyResumableUpload({
          expectedFolderId: 'materials-dir',
          expectedSizeBytes: 2048,
          fileName: 'expected-name.pdf',
          mimeType: 'application/pdf',
          providerFileId: 'file-name-mismatch',
          credentials,
        }),
      ).rejects.toThrow(ValidationException);
    });

    it('успешно верифицирует файл при совпадении parents, mimeType, name и size', async () => {
      fetchSpy
        .mockResolvedValueOnce(jsonResponse({ access_token: 'access-ok' }))
        .mockResolvedValueOnce(
          jsonResponse({
            id: 'file-ok-1',
            name: 'final-cut.mov',
            mimeType: 'video/quicktime',
            size: '4096',
            parents: ['materials-dir'],
            trashed: false,
            webViewLink: 'https://drive.google.com/file/d/file-ok-1/view',
          }),
        );

      const result = await provider.verifyResumableUpload({
        expectedFolderId: 'materials-dir',
        expectedSizeBytes: 4096,
        fileName: 'final-cut.mov',
        mimeType: 'video/quicktime',
        providerFileId: 'file-ok-1',
        credentials,
      });

      expect(result).toEqual({
        provider: StorageProvider.GOOGLE_DRIVE,
        providerFileId: 'file-ok-1',
        webViewLink: 'https://drive.google.com/file/d/file-ok-1/view',
        sizeBytes: 4096,
      });
    });
  });

  describe('AbortSignal.timeout() на всех fetch-вызовах (LOW #49)', () => {
    it('передаёт AbortSignal.timeout с корректными значениями для всех операций', async () => {
      const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');

      // 1. uploadFile → refreshAccessToken (15_000) + uploadFile (60_000)
      fetchSpy
        .mockResolvedValueOnce(jsonResponse({ access_token: 'a1' }))
        .mockResolvedValueOnce(jsonResponse({ id: 'f1', size: '5' }));

      await provider.uploadFile({
        folderId: 'materials-dir',
        fileName: 'test.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('hello'),
        credentials,
      });

      // 2. initiateResumableUpload → refreshAccessToken (15_000) + createResumable (15_000)
      fetchSpy
        .mockResolvedValueOnce(jsonResponse({ access_token: 'a2' }))
        .mockResolvedValueOnce(
          new Response(null, {
            status: 200,
            headers: {
              Location: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1',
            },
          }),
        );

      await provider.initiateResumableUpload({
        folderId: 'materials-dir',
        fileName: 'video.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 100,
        clientOrigin: 'https://studio.hlopushka.local',
        credentials,
      });

      // 3. abortResumableUpload → refreshAccessToken (15_000) + abort (10_000)
      fetchSpy
        .mockResolvedValueOnce(jsonResponse({ access_token: 'a3' }))
        .mockResolvedValueOnce(new Response(null, { status: 404 }));

      await provider.abortResumableUpload({
        uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1',
        credentials,
      });

      // 4. deleteFile → refreshAccessToken (15_000) + delete (15_000)
      fetchSpy
        .mockResolvedValueOnce(jsonResponse({ access_token: 'a4' }))
        .mockResolvedValueOnce(new Response(null, { status: 204 }));

      await provider.deleteFile('f1', credentials);

      expect(timeoutSpy.mock.calls.map((args) => args[0])).toEqual([
        15_000, // refreshAccessToken (uploadFile)
        60_000, // uploadFile
        15_000, // refreshAccessToken (initiateResumableUpload)
        15_000, // initiateResumableUpload
        15_000, // refreshAccessToken (abortResumableUpload)
        10_000, // abortResumableUpload
        15_000, // refreshAccessToken (deleteFile)
        15_000, // deleteFile
      ]);

      for (const [, init] of fetchSpy.mock.calls as Array<[string, RequestInit]>) {
        expect(init.signal).toBeInstanceOf(AbortSignal);
      }
    });
  });
});
