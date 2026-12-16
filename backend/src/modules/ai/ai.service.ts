import { Inject, Injectable } from '@nestjs/common';

import {
  ALLOWED_GEMINI_MODELS,
  AllowedGeminiModel,
  StudioAiStatusDto,
  UpsertStudioAiKeyDto,
} from '@hlopushka/shared';

import { ErrorCodes, ValidationException } from '@/core/exceptions';
import { AppLogger } from '@/core/patterns/singleton';
import { FallbackHeuristicAiAnalyzer, IAiMessageAnalyzer } from '@/core/patterns/strategy';

import { APP_CONFIG, AppConfig } from '@/config/app.config';
import { GeminiAiProvider } from '@/infrastructure/ai/gemini-ai.provider';
import { TokenCipher } from '@/infrastructure/storage';

import { AiRepository } from './ai.repository';

const LOG_CONTEXT = 'AiService';
const KEY_VALIDATION_TIMEOUT_MS = 10_000;
const MIN_API_KEY_LENGTH = 10;
const INVALID_KEY_MESSAGE =
  'Не удалось проверить API-ключ Gemini. Проверьте ключ и доступность модели.';

/**
 * Управление собственными Gemini API-ключами студий (BYOK) и выбор активного
 * анализатора сообщений (`IAiMessageAnalyzer`) в контексте конкретной студии.
 *
 * Ключи хранятся в БД исключительно в зашифрованном виде (`AES-256-GCM` через `TokenCipher`)
 * и никогда не возвращаются в HTTP-ответах и не попадают в логи.
 */
@Injectable()
export class AiService {
  private readonly logger = AppLogger.getInstance();

  constructor(
    private readonly repo: AiRepository,
    private readonly cipher: TokenCipher,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Возвращает текущий режим и статус ИИ-анализа студии без раскрытия API-ключа. */
  public async getStatus(studioId: string): Promise<StudioAiStatusDto> {
    const row = await this.repo.findByStudioId(studioId);
    if (row) {
      return {
        connected: true,
        mode: 'studio_key',
        model: row.model,
        keyHint: row.keyHint,
        connectedAt: row.updatedAt.toISOString(),
        availableModels: ALLOWED_GEMINI_MODELS,
      };
    }

    if (this.config.gemini && this.config.geminiAllowServerFallback) {
      return {
        connected: true,
        mode: 'server_fallback',
        model: this.config.gemini.model,
        keyHint: null,
        connectedAt: null,
        availableModels: ALLOWED_GEMINI_MODELS,
      };
    }

    return {
      connected: false,
      mode: 'heuristic',
      model: 'local-heuristic',
      keyHint: null,
      connectedAt: null,
      availableModels: ALLOWED_GEMINI_MODELS,
    };
  }

  /**
   * Проверяет Gemini API-ключ против Google API, шифрует его (`AES-256-GCM`),
   * сохраняет в БД с маской `...XXXX` и возвращает обновлённый статус без секрета.
   *
   * @throws ValidationException `AI_KEY_INVALID` — ключ не прошёл проверку или модель недоступна
   */
  public async saveStudioKey(
    studioId: string,
    userId: string,
    dto: UpsertStudioAiKeyDto,
  ): Promise<StudioAiStatusDto> {
    const apiKey = dto.apiKey.trim();
    const model: AllowedGeminiModel = dto.model ?? ALLOWED_GEMINI_MODELS[0];

    if (apiKey.length < MIN_API_KEY_LENGTH) {
      throw new ValidationException(INVALID_KEY_MESSAGE, null, ErrorCodes.AI_KEY_INVALID);
    }

    await this.validateGeminiKey(apiKey, model);

    const encryptedApiKey = this.cipher.encrypt(apiKey, `studio-ai:${studioId}`);
    const keyHint = `...${apiKey.slice(-4)}`;

    const saved = await this.repo.upsert({
      studioId,
      encryptedApiKey,
      keyHint,
      model,
      connectedById: userId,
    });

    return {
      connected: true,
      mode: 'studio_key',
      model: saved.model,
      keyHint: saved.keyHint,
      connectedAt: saved.updatedAt.toISOString(),
      availableModels: ALLOWED_GEMINI_MODELS,
    };
  }

  /** Идемпотентно отключает собственный Gemini API-ключ студии. */
  public async removeStudioKey(studioId: string): Promise<void> {
    await this.repo.deleteByStudioId(studioId);
  }

  /**
   * Выбирает стратегию ИИ-анализа (`IAiMessageAnalyzer`) для конкретной студии:
   * 1. Собственный BYOK-ключ студии из БД (`GeminiAiProvider`).
   * 2. Серверный `GEMINI_API_KEY` — только если явно включён флаг `GEMINI_ALLOW_SERVER_FALLBACK=true`.
   * 3. Локальный эвристический анализатор `FallbackHeuristicAiAnalyzer`.
   */
  public async resolveAnalyzerForStudio(studioId: string): Promise<IAiMessageAnalyzer> {
    const row = await this.repo.findByStudioId(studioId);
    if (row) {
      try {
        const apiKey = this.cipher.decrypt(row.encryptedApiKey, `studio-ai:${studioId}`);
        return new GeminiAiProvider({
          apiKey,
          model: row.model,
          baseUrl: this.config.geminiBaseUrl,
        });
      } catch (err: unknown) {
        const reason = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `Не удалось расшифровать Gemini API-ключ студии ${studioId}: ${reason}; переключение на локальный эвристический анализатор`,
          LOG_CONTEXT,
        );
        return new FallbackHeuristicAiAnalyzer();
      }
    }

    if (this.config.gemini && this.config.geminiAllowServerFallback) {
      return new GeminiAiProvider(this.config.gemini);
    }

    return new FallbackHeuristicAiAnalyzer();
  }

  /** Проверяет валидность API-ключа и доступность модели через `GET /v1beta/models/:model`. */
  private async validateGeminiKey(apiKey: string, model: AllowedGeminiModel): Promise<void> {
    const baseUrl = this.config.geminiBaseUrl.replace(/\/+$/, '');
    const endpoint = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}`;

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'GET',
        headers: {
          'x-goog-api-key': apiKey,
        },
        signal: AbortSignal.timeout(KEY_VALIDATION_TIMEOUT_MS),
      });
    } catch (err: unknown) {
      const rawReason = err instanceof Error ? err.message : String(err);
      const sanitized = apiKey.length > 0 ? rawReason.split(apiKey).join('[REDACTED]') : rawReason;
      this.logger.warn(
        `Сетевая ошибка при проверке Gemini API-ключа (модель ${model}): ${sanitized}`,
        LOG_CONTEXT,
      );
      throw new ValidationException(INVALID_KEY_MESSAGE, null, ErrorCodes.AI_KEY_INVALID);
    }

    if (!response.ok) {
      this.logger.warn(
        `Проверка Gemini API-ключа отклонена со статусом ${response.status} (модель ${model})`,
        LOG_CONTEXT,
      );
      throw new ValidationException(INVALID_KEY_MESSAGE, null, ErrorCodes.AI_KEY_INVALID);
    }
  }
}
