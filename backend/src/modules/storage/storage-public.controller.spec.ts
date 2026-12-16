import { PassThrough, Readable } from 'node:stream';

import type { Request, Response } from 'express';

import { AppLogger } from '@/core/patterns/singleton';

import type { AppConfig } from '@/config/app.config';
import type { IDevStoredFileStream } from '@/infrastructure/storage';

import { StoragePublicController } from './storage-public.controller';
import {
  GOOGLE_OAUTH_NONCE_COOKIE,
  GOOGLE_OAUTH_NONCE_COOKIE_PATH,
  StorageService,
} from './storage.service';

function createConfig(): AppConfig {
  return {
    port: 4000,
    databaseUrl: 'postgresql://localhost:5432/hlopushka',
    jwtAccessSecret: 'a'.repeat(32),
    jwtRefreshSecret: 'b'.repeat(32),
    encryptionKey: 'test-encryption-key-0123456789abcdef',
    frontendOrigin: 'http://localhost:3000',
    publicApiUrl: 'http://localhost:4000/api',
    storageMaxUploadBytes: 50 * 1024 * 1024,
    storageMaxResumableUploadBytes: 10240 * 1024 * 1024,
    googleDrive: null,
    smtp: null,
    telegram: null,
    gemini: null,
    geminiBaseUrl: 'https://generativelanguage.googleapis.com',
    geminiAllowServerFallback: false,
    isProduction: false,
  };
}

class MockWritableResponse extends PassThrough {
  public readonly headers = new Map<string, string>();
  public statusCode = 200;
  public headersSent = false;
  public redirectedTo: string | null = null;
  public clearedCookies: Array<{ name: string; options: Record<string, unknown> }> = [];

  public setHeader(name: string, value: string | number): this {
    this.headers.set(name.toLowerCase(), String(value));
    return this;
  }

  public status(code: number): this {
    this.statusCode = code;
    return this;
  }

  public redirect(url: string): void {
    this.redirectedTo = url;
    this.end();
  }

  public clearCookie(name: string, options: Record<string, unknown>): this {
    this.clearedCookies.push({ name, options });
    return this;
  }
}

describe('StoragePublicController — XSS-заголовки, потоковая отдача и OAuth callback', () => {
  let storageMock: {
    readDevFileStreamForUser: jest.Mock<Promise<IDevStoredFileStream>, [string, string]>;
    handleGoogleCallback: jest.Mock<Promise<string>, [string, string, string | undefined]>;
    writeDevUploadChunk: jest.Mock;
  };
  let controller: StoragePublicController;

  beforeEach(() => {
    storageMock = {
      readDevFileStreamForUser: jest.fn(),
      handleGoogleCallback: jest.fn(),
      writeDevUploadChunk: jest.fn(),
    };
    controller = new StoragePublicController(
      storageMock as unknown as StorageService,
      createConfig(),
    );
  });

  afterEach(() => {
    AppLogger.getInstance().setSink(null);
  });

  describe('getDevFile', () => {
    it.each([
      ['text/html', 'evil.html'],
      ['text/html; charset=utf-8', 'evil2.html'],
      ['image/svg+xml', 'xss.svg'],
      ['application/javascript', 'payload.js'],
      ['text/xml', 'feed.xml'],
    ])('для опасного MIME %s принудительно выставляет octet-stream, attachment и sandbox CSP', async (mimeType, fileName) => {
      const payload = Buffer.from('<script>alert(1)</script>', 'utf8');
      storageMock.readDevFileStreamForUser.mockResolvedValue({
        stream: Readable.from([payload]),
        fileName,
        mimeType,
        sizeBytes: payload.length,
      });

      const res = new MockWritableResponse();
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));

      await controller.getDevFile(
        '44444444-4444-4444-8444-444444444444',
        { id: 'user-1' },
        res as unknown as Response,
      );

      expect(res.headers.get('content-type')).toBe('application/octet-stream');
      expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename=/);
      expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(Buffer.concat(chunks).toString('utf8')).toBe('<script>alert(1)</script>');
    });

    it('для безопасных MIME-типов разрешает inline, сохраняя sandbox CSP и nosniff', async () => {
      const payload = Buffer.from('PNGDATA', 'utf8');
      storageMock.readDevFileStreamForUser.mockResolvedValue({
        stream: Readable.from([payload]),
        fileName: 'frame.png',
        mimeType: 'image/png',
        sizeBytes: payload.length,
      });

      const res = new MockWritableResponse();
      await controller.getDevFile(
        '44444444-4444-4444-8444-444444444444',
        { id: 'user-1' },
        res as unknown as Response,
      );

      expect(res.headers.get('content-type')).toBe('image/png');
      expect(res.headers.get('content-disposition')).toMatch(/^inline; filename="frame\.png"/);
      expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('content-length')).toBe(String(payload.length));
    });

    it('безопасно обрабатывает ошибку потока чтения без падения процесса', async () => {
      const brokenStream = new Readable({
        read() {
          this.destroy(new Error('Disk read EIO'));
        },
      });
      storageMock.readDevFileStreamForUser.mockResolvedValue({
        stream: brokenStream,
        fileName: 'clip.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 100,
      });

      const warnings: string[] = [];
      AppLogger.getInstance().setSink((line, level) => {
        if (level === 'WARN') warnings.push(line);
      });

      const res = new MockWritableResponse();
      await expect(
        controller.getDevFile(
          '44444444-4444-4444-8444-444444444444',
          { id: 'user-1' },
          res as unknown as Response,
        ),
      ).resolves.toBeUndefined();

      expect(res.statusCode).toBe(500);
      expect(warnings.some((line) => line.includes('Disk read EIO'))).toBe(true);
    });
  });

  describe('handleGoogleCallback', () => {
    it('передаёт cookie-nonce в StorageService и очищает cookie на ответе', async () => {
      storageMock.handleGoogleCallback.mockResolvedValue(
        'http://localhost:3000/studios/s1/integrations?google=connected',
      );
      const req = {
        cookies: { [GOOGLE_OAUTH_NONCE_COOKIE]: 'nonce-abc-123' },
      } as unknown as Request;
      const res = new MockWritableResponse();

      await controller.handleGoogleCallback(
        'code-1',
        'state-1',
        undefined,
        req,
        res as unknown as Response,
      );

      expect(storageMock.handleGoogleCallback).toHaveBeenCalledWith(
        'code-1',
        'state-1',
        'nonce-abc-123',
      );
      expect(res.clearedCookies).toEqual([
        {
          name: GOOGLE_OAUTH_NONCE_COOKIE,
          options: {
            httpOnly: true,
            sameSite: 'lax',
            secure: false,
            path: GOOGLE_OAUTH_NONCE_COOKIE_PATH,
          },
        },
      ]);
      expect(res.redirectedTo).toBe(
        'http://localhost:3000/studios/s1/integrations?google=connected',
      );
    });

    it('санитизирует oauthError (удаляет CR/LF/control-символы и обрезает до 64 символов) перед логированием', async () => {
      const warnings: string[] = [];
      AppLogger.getInstance().setSink((line, level) => {
        if (level === 'WARN') warnings.push(line);
      });

      const longForgedError = `access_denied\r\n[INFO] forged log line ${'X'.repeat(100)}`;
      const req = { cookies: {} } as unknown as Request;
      const res = new MockWritableResponse();

      await controller.handleGoogleCallback(
        undefined,
        undefined,
        longForgedError,
        req,
        res as unknown as Response,
      );

      expect(res.redirectedTo).toBe('http://localhost:3000/projects?google=error');
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).not.toMatch(/[\r\n]/);
      const suffix = warnings[0]!.split('вернул ошибку: ')[1] ?? '';
      expect(suffix.length).toBeLessThanOrEqual(64);
    });
  });
});
