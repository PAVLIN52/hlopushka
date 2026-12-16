import { ALLOWED_GEMINI_MODELS } from '@hlopushka/shared';

import { ErrorCodes, ValidationException } from '@/core/exceptions';
import { AppLogger } from '@/core/patterns/singleton';
import { FallbackHeuristicAiAnalyzer } from '@/core/patterns/strategy';

import { AppConfig } from '@/config/app.config';
import { GeminiAiProvider } from '@/infrastructure/ai/gemini-ai.provider';
import { TokenCipher } from '@/infrastructure/storage';

import {
  AiRepository,
  StudioAiConnectionRecord,
  UpsertStudioAiConnectionData,
} from './ai.repository';
import { AiService } from './ai.service';

const STUDIO_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_STUDIO_ID = '22222222-2222-4222-8222-222222222222';
const HEAD_USER_ID = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-12-16T18:00:00.000Z');

function makeConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    port: 4000,
    databaseUrl: 'postgresql://localhost:5432/hlopushka',
    jwtAccessSecret: 'a'.repeat(32),
    jwtRefreshSecret: 'b'.repeat(32),
    encryptionKey: 'ai-test-encryption-key-0123456789abcdef',
    frontendOrigin: 'http://localhost:3000',
    publicApiUrl: 'http://localhost:4000/api',
    storageMaxUploadBytes: 50 * 1024 * 1024,
    storageMaxResumableUploadBytes: 1024 * 1024 * 1024,
    googleDrive: null,
    telegram: null,
    gemini: null,
    geminiBaseUrl: 'https://gemini-proxy.example.com',
    geminiAllowServerFallback: false,
    smtp: null,
    isProduction: false,
    ...overrides,
  };
}

class FakeAiRepository {
  public readonly connections = new Map<string, StudioAiConnectionRecord>();
  public readonly deleteCalls: string[] = [];

  public async findByStudioId(studioId: string): Promise<StudioAiConnectionRecord | null> {
    return this.connections.get(studioId) ?? null;
  }

  public async upsert(data: UpsertStudioAiConnectionData): Promise<StudioAiConnectionRecord> {
    const existing = this.connections.get(data.studioId);
    const record: StudioAiConnectionRecord = {
      id: existing?.id ?? 'ai-conn-1',
      studioId: data.studioId,
      provider: 'gemini',
      encryptedApiKey: data.encryptedApiKey,
      keyHint: data.keyHint,
      model: data.model,
      connectedById: data.connectedById,
      createdAt: existing?.createdAt ?? NOW,
      updatedAt: NOW,
    };
    this.connections.set(data.studioId, record);
    return record;
  }

  public async deleteByStudioId(studioId: string): Promise<void> {
    this.deleteCalls.push(studioId);
    this.connections.delete(studioId);
  }
}

describe('AiService — BYOK Gemini API-ключи студий и выбор анализатора', () => {
  let repo: FakeAiRepository;
  let config: AppConfig;
  let cipher: TokenCipher;
  let service: AiService;

  const createService = (cfg: AppConfig): AiService => {
    cipher = new TokenCipher(cfg);
    return new AiService(repo as unknown as AiRepository, cipher, cfg);
  };

  beforeEach(() => {
    repo = new FakeAiRepository();
    config = makeConfig();
    service = createService(config);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('getStatus', () => {
    it('возвращает режим studio_key с маской и датой обновления, не раскрывая секрет', async () => {
      const secretKey = 'AIzaSyTestStudioSecretKey1234';
      repo.connections.set(STUDIO_ID, {
        id: 'ai-conn-1',
        studioId: STUDIO_ID,
        provider: 'gemini',
        encryptedApiKey: cipher.encrypt(secretKey),
        keyHint: '...1234',
        model: 'gemini-3-flash-preview',
        connectedById: HEAD_USER_ID,
        createdAt: new Date('2026-12-10T10:00:00.000Z'),
        updatedAt: NOW,
      });

      const status = await service.getStatus(STUDIO_ID);

      expect(status).toEqual({
        connected: true,
        mode: 'studio_key',
        model: 'gemini-3-flash-preview',
        keyHint: '...1234',
        connectedAt: NOW.toISOString(),
        availableModels: ALLOWED_GEMINI_MODELS,
      });
      expect(JSON.stringify(status)).not.toContain(secretKey);
      expect('encryptedApiKey' in status).toBe(false);
    });

    it('возвращает режим server_fallback только при наличии config.gemini и geminiAllowServerFallback = true', async () => {
      const cfg = makeConfig({
        gemini: {
          apiKey: 'AIzaSyServerFallbackKey9999',
          model: 'gemini-3.1-pro-preview',
          baseUrl: 'https://gemini-proxy.example.com',
        },
        geminiAllowServerFallback: true,
      });
      service = createService(cfg);

      const status = await service.getStatus(STUDIO_ID);

      expect(status).toEqual({
        connected: true,
        mode: 'server_fallback',
        model: 'gemini-3.1-pro-preview',
        keyHint: null,
        connectedAt: null,
        availableModels: ALLOWED_GEMINI_MODELS,
      });
    });

    it('возвращает режим heuristic, если серверный ключ задан, но geminiAllowServerFallback = false', async () => {
      const cfg = makeConfig({
        gemini: {
          apiKey: 'AIzaSyServerPrivateKey8888',
          model: 'gemini-3.5-flash-lite',
          baseUrl: 'https://gemini-proxy.example.com',
        },
        geminiAllowServerFallback: false,
      });
      service = createService(cfg);

      const status = await service.getStatus(STUDIO_ID);

      expect(status).toEqual({
        connected: false,
        mode: 'heuristic',
        model: 'local-heuristic',
        keyHint: null,
        connectedAt: null,
        availableModels: ALLOWED_GEMINI_MODELS,
      });
    });
  });

  describe('saveStudioKey', () => {
    it('проверяет ключ через x-goog-api-key (не в URL), шифрует через TokenCipher и возвращает маску ...XXXX', async () => {
      const plainKey = 'AIzaSyStudioValidKey7777';
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
      } as Response);

      const status = await service.saveStudioKey(STUDIO_ID, HEAD_USER_ID, {
        apiKey: `  ${plainKey}  `,
      });

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = fetchSpy.mock.calls[0]!;
      expect(calledUrl).toBe(
        `https://gemini-proxy.example.com/v1beta/models/${ALLOWED_GEMINI_MODELS[0]}`,
      );
      expect(String(calledUrl)).not.toContain(plainKey);
      expect(calledInit?.method).toBe('GET');
      expect(calledInit?.headers).toEqual({ 'x-goog-api-key': plainKey });

      const saved = repo.connections.get(STUDIO_ID);
      expect(saved).toBeDefined();
      expect(saved?.keyHint).toBe('...7777');
      expect(saved?.model).toBe(ALLOWED_GEMINI_MODELS[0]);
      expect(saved?.connectedById).toBe(HEAD_USER_ID);
      expect(saved?.encryptedApiKey).toMatch(/^v2:/);
      expect(saved?.encryptedApiKey).not.toContain(plainKey);
      expect(cipher.decrypt(saved!.encryptedApiKey, `studio-ai:${STUDIO_ID}`)).toBe(plainKey);
      expect(() => cipher.decrypt(saved!.encryptedApiKey)).toThrow(ValidationException);
      expect(() =>
        cipher.decrypt(saved!.encryptedApiKey, `studio-ai:${OTHER_STUDIO_ID}`),
      ).toThrow(ValidationException);

      expect(status).toEqual({
        connected: true,
        mode: 'studio_key',
        model: ALLOWED_GEMINI_MODELS[0],
        keyHint: '...7777',
        connectedAt: NOW.toISOString(),
        availableModels: ALLOWED_GEMINI_MODELS,
      });
      expect(JSON.stringify(status)).not.toContain(plainKey);
    });

    it('сохраняет явно указанную допустимую модель из ALLOWED_GEMINI_MODELS', async () => {
      const plainKey = 'AIzaSyCustomModelKey4321';
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
      } as Response);

      const status = await service.saveStudioKey(STUDIO_ID, HEAD_USER_ID, {
        apiKey: plainKey,
        model: 'gemini-3-flash-preview',
      });

      expect(fetchSpy.mock.calls[0]?.[0]).toBe(
        'https://gemini-proxy.example.com/v1beta/models/gemini-3-flash-preview',
      );
      expect(status.model).toBe('gemini-3-flash-preview');
      expect(repo.connections.get(STUDIO_ID)?.model).toBe('gemini-3-flash-preview');
    });

    it('отклоняет невалидный ключ (HTTP 403) с кодом AI_KEY_INVALID без сохранения и утечки секрета', async () => {
      const plainKey = 'AIzaSyInvalidSecretKey0000';
      const warnSpy = jest.spyOn(AppLogger.getInstance(), 'warn').mockImplementation(() => {});
      jest.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: false,
        status: 403,
      } as Response);

      try {
        await service.saveStudioKey(STUDIO_ID, HEAD_USER_ID, { apiKey: plainKey });
        fail('Ожидалось исключение ValidationException');
      } catch (error: unknown) {
        expect(error).toBeInstanceOf(ValidationException);
        expect(error).toMatchObject({ code: ErrorCodes.AI_KEY_INVALID });
        expect((error as Error).message).not.toContain(plainKey);
      }

      expect(repo.connections.has(STUDIO_ID)).toBe(false);
      for (const call of warnSpy.mock.calls) {
        expect(String(call[0])).not.toContain(plainKey);
      }
    });

    it('отклоняет сетевую ошибку с AI_KEY_INVALID и вырезает ключ из текста логов', async () => {
      const plainKey = 'AIzaSyNetworkErrorKey5555';
      const warnSpy = jest.spyOn(AppLogger.getInstance(), 'warn').mockImplementation(() => {});
      jest
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error(`request failed with key ${plainKey}`));

      try {
        await service.saveStudioKey(STUDIO_ID, HEAD_USER_ID, { apiKey: plainKey });
        fail('Ожидалось исключение ValidationException');
      } catch (error: unknown) {
        expect(error).toBeInstanceOf(ValidationException);
        expect(error).toMatchObject({ code: ErrorCodes.AI_KEY_INVALID });
        expect((error as Error).message).not.toContain(plainKey);
      }

      expect(repo.connections.has(STUDIO_ID)).toBe(false);
      expect(warnSpy).toHaveBeenCalled();
      for (const call of warnSpy.mock.calls) {
        expect(String(call[0])).not.toContain(plainKey);
      }
    });

    it('отклоняет ключ из пробелов короче 10 символов после trim без сетевого запроса', async () => {
      const fetchSpy = jest.spyOn(globalThis, 'fetch');

      await expect(
        service.saveStudioKey(STUDIO_ID, HEAD_USER_ID, { apiKey: '   short   ' }),
      ).rejects.toMatchObject({ code: ErrorCodes.AI_KEY_INVALID });

      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('removeStudioKey', () => {
    it('удаляет ключ студии и остаётся идемпотентным при повторном вызове', async () => {
      repo.connections.set(STUDIO_ID, {
        id: 'ai-conn-1',
        studioId: STUDIO_ID,
        provider: 'gemini',
        encryptedApiKey: cipher.encrypt('AIzaSyToBeRemoved1234'),
        keyHint: '...1234',
        model: 'gemini-3.5-flash-lite',
        connectedById: HEAD_USER_ID,
        createdAt: NOW,
        updatedAt: NOW,
      });

      await service.removeStudioKey(STUDIO_ID);
      await service.removeStudioKey(STUDIO_ID);

      expect(repo.connections.has(STUDIO_ID)).toBe(false);
      expect(repo.deleteCalls).toEqual([STUDIO_ID, STUDIO_ID]);
    });
  });

  describe('resolveAnalyzerForStudio', () => {
    it('использует собственный ключ студии (изолированно от серверного ключа) и передаёт его в Gemini', async () => {
      const studioKey = 'AIzaSyStudioOwnSecret1111';
      const serverKey = 'AIzaSyServerSharedKey2222';
      const cfg = makeConfig({
        gemini: {
          apiKey: serverKey,
          model: 'gemini-3.1-pro-preview',
          baseUrl: 'https://gemini-proxy.example.com',
        },
        geminiAllowServerFallback: true,
      });
      service = createService(cfg);

      repo.connections.set(STUDIO_ID, {
        id: 'ai-conn-1',
        studioId: STUDIO_ID,
        provider: 'gemini',
        encryptedApiKey: cipher.encrypt(studioKey, `studio-ai:${STUDIO_ID}`),
        keyHint: '...1111',
        model: 'gemini-3-flash-preview',
        connectedById: HEAD_USER_ID,
        createdAt: NOW,
        updatedAt: NOW,
      });

      const analyzer = await service.resolveAnalyzerForStudio(STUDIO_ID);
      expect(analyzer).toBeInstanceOf(GeminiAiProvider);
      expect(analyzer.providerName).toBe('gemini');
      expect(analyzer.modelName).toBe('gemini-3-flash-preview');

      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      title: 'Тест',
                      summary: 'Кратко',
                      suggestedProjectId: null,
                      suggestedTaskType: 'OTHER',
                      suggestedDeadline: null,
                    }),
                  },
                ],
              },
            },
          ],
        }),
      } as Response);

      await analyzer.analyze({
        messages: [{ senderName: 'Аня', text: 'Проверяем ключ студии' }],
        projects: [],
      });

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy.mock.calls[0]?.[1]?.headers).toEqual({
        'Content-Type': 'application/json',
        'x-goog-api-key': studioKey,
      });
    });

    it('при несовпадении AAD (подмена шифротекста из другой студии) деградирует на FallbackHeuristicAiAnalyzer', async () => {
      const warnSpy = jest.spyOn(AppLogger.getInstance(), 'warn').mockImplementation(() => {});
      repo.connections.set(STUDIO_ID, {
        id: 'ai-conn-swapped',
        studioId: STUDIO_ID,
        provider: 'gemini',
        encryptedApiKey: cipher.encrypt('AIzaSyOtherStudioKey9999', `studio-ai:${OTHER_STUDIO_ID}`),
        keyHint: '...9999',
        model: 'gemini-3.5-flash-lite',
        connectedById: HEAD_USER_ID,
        createdAt: NOW,
        updatedAt: NOW,
      });

      const analyzer = await service.resolveAnalyzerForStudio(STUDIO_ID);

      expect(analyzer).toBeInstanceOf(FallbackHeuristicAiAnalyzer);
      expect(analyzer.providerName).toBe('heuristic');
      expect(warnSpy).toHaveBeenCalled();
    });

    it('прозрачно расшифровывает legacy v1-ключ без AAD для обратной совместимости при обновлении', async () => {
      const legacyKey = 'AIzaSyLegacyV1StudioKey8888';
      repo.connections.set(STUDIO_ID, {
        id: 'ai-conn-legacy',
        studioId: STUDIO_ID,
        provider: 'gemini',
        encryptedApiKey: cipher.encrypt(legacyKey),
        keyHint: '...8888',
        model: 'gemini-3-flash-preview',
        connectedById: HEAD_USER_ID,
        createdAt: NOW,
        updatedAt: NOW,
      });

      const analyzer = await service.resolveAnalyzerForStudio(STUDIO_ID);

      expect(analyzer).toBeInstanceOf(GeminiAiProvider);
      expect(analyzer.providerName).toBe('gemini');
    });

    it('при повреждённом шифротексте в БД безопасно деградирует на FallbackHeuristicAiAnalyzer', async () => {
      const warnSpy = jest.spyOn(AppLogger.getInstance(), 'warn').mockImplementation(() => {});
      repo.connections.set(STUDIO_ID, {
        id: 'ai-conn-broken',
        studioId: STUDIO_ID,
        provider: 'gemini',
        encryptedApiKey: 'corrupted-ciphertext',
        keyHint: '...0000',
        model: 'gemini-3.5-flash-lite',
        connectedById: HEAD_USER_ID,
        createdAt: NOW,
        updatedAt: NOW,
      });

      const analyzer = await service.resolveAnalyzerForStudio(STUDIO_ID);

      expect(analyzer).toBeInstanceOf(FallbackHeuristicAiAnalyzer);
      expect(analyzer.providerName).toBe('heuristic');
      expect(warnSpy).toHaveBeenCalled();
    });

    it('отдаёт серверный GeminiAiProvider только когда geminiAllowServerFallback = true', async () => {
      const cfg = makeConfig({
        gemini: {
          apiKey: 'AIzaSyServerFallback3333',
          model: 'gemini-3.1-flash-lite',
          baseUrl: 'https://gemini-proxy.example.com',
        },
        geminiAllowServerFallback: true,
      });
      service = createService(cfg);

      const analyzer = await service.resolveAnalyzerForStudio(OTHER_STUDIO_ID);

      expect(analyzer).toBeInstanceOf(GeminiAiProvider);
      expect(analyzer.providerName).toBe('gemini');
      expect(analyzer.modelName).toBe('gemini-3.1-flash-lite');
    });

    it('отдаёт FallbackHeuristicAiAnalyzer, если у студии нет ключа и geminiAllowServerFallback = false', async () => {
      const cfg = makeConfig({
        gemini: {
          apiKey: 'AIzaSyServerPrivate4444',
          model: 'gemini-3.5-flash-lite',
          baseUrl: 'https://gemini-proxy.example.com',
        },
        geminiAllowServerFallback: false,
      });
      service = createService(cfg);

      const analyzer = await service.resolveAnalyzerForStudio(OTHER_STUDIO_ID);

      expect(analyzer).toBeInstanceOf(FallbackHeuristicAiAnalyzer);
      expect(analyzer.providerName).toBe('heuristic');
      expect(analyzer.modelName).toBe('local-heuristic');
    });
  });
});
