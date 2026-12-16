import { Injectable } from '@nestjs/common';

import { AppLogger } from '@/core/patterns/singleton';
import {
  buildAiAnalysisSystemPrompt,
  buildAiAnalysisUserPrompt,
  FallbackHeuristicAiAnalyzer,
  IAiMediaPart,
  IAiMessageAnalysisInput,
  IAiMessageAnalysisResult,
  IAiMessageAnalyzer,
  parseAiAnalysisJson,
} from '@/core/patterns/strategy';

import { IGeminiConfig } from '@/config/app.config';

const LOG_CONTEXT = 'GeminiAiProvider';
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const REQUEST_TIMEOUT_MS = 15_000;
const MULTIMODAL_REQUEST_TIMEOUT_MS = 25_000;
const MAX_RETRY_ATTEMPTS = 1;
const RETRY_DELAY_MS = 200;

interface IGeminiCandidatePart {
  readonly text?: unknown;
}

interface IGeminiCandidate {
  readonly content?: {
    readonly parts?: readonly IGeminiCandidatePart[];
  };
}

interface IGeminiGenerateContentResponse {
  readonly candidates?: readonly IGeminiCandidate[];
}

/** Дополнительные параметры HTTP-вызова Gemini API (используются в том числе в тестах). */
export interface IGeminiProviderOptions {
  readonly timeoutMs?: number;
  readonly retryDelayMs?: number;
}

/** Проверяет, следует ли повторить запрос при данном HTTP-статусе (429 или 5xx). */
function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

/** Извлекает объединённый текст первого кандидата из ответа Gemini `generateContent`. */
function extractGeminiResponseText(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const typed = payload as IGeminiGenerateContentResponse;
  const parts = typed.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts) || parts.length === 0) return null;

  const textChunks = parts
    .map((part) => (typeof part?.text === 'string' ? part.text : ''))
    .filter((chunk) => chunk.length > 0);

  if (textChunks.length === 0) return null;
  return textChunks.join('\n').trim();
}

/** Небольшая пауза между попытками запроса. */
function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Паттерн «Стратегия» (Strategy, принцип V).
 *
 * Инфраструктурная реализация `IAiMessageAnalyzer` поверх Gemini API (`generateContent`).
 * Поддерживает проксируемый `baseUrl`, передаёт API-ключ исключительно через заголовок
 * `x-goog-api-key` и при любой сетевой/серверной ошибке или невалидном ответе модели
 * деградирует до локальной стратегии `FallbackHeuristicAiAnalyzer`.
 */
@Injectable()
export class GeminiAiProvider implements IAiMessageAnalyzer {
  private readonly logger = AppLogger.getInstance();
  private readonly fallback = new FallbackHeuristicAiAnalyzer();
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly retryDelayMs: number;

  public readonly providerName = 'gemini' as const;
  public readonly modelName: string;

  /** Инициализирует провайдер Gemini API параметрами из конфигурации приложения. */
  constructor(config: IGeminiConfig, options: IGeminiProviderOptions = {}) {
    this.apiKey = config.apiKey;
    this.modelName = config.model.trim() || DEFAULT_GEMINI_MODEL;
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
    this.retryDelayMs = options.retryDelayMs ?? RETRY_DELAY_MS;
  }

  /**
   * Отправляет сообщения в Gemini `generateContent` и возвращает структурированный разбор.
   * Гарантированно не выбрасывает сетевых исключений: при сбое возвращает эвристический разбор.
   */
  public async analyze(input: IAiMessageAnalysisInput): Promise<IAiMessageAnalysisResult> {
    const fallbackResult = await this.fallback.analyze(input);
    const rawText = await this.requestGenerateContent(
      buildAiAnalysisSystemPrompt(),
      buildAiAnalysisUserPrompt(input),
      input.mediaParts,
    );

    if (!rawText) {
      return fallbackResult;
    }

    const parsed = parseAiAnalysisJson(rawText, input.projects, fallbackResult);
    if (parsed === fallbackResult) {
      this.logSafeWarning(
        `Gemini API вернул нераспознаваемый JSON для модели ${this.modelName}; использован локальный эвристический разбор`,
      );
    }
    return parsed;
  }

  private buildEndpointUrl(): string {
    return `${this.baseUrl}/v1beta/models/${encodeURIComponent(this.modelName)}:generateContent`;
  }

  private async requestGenerateContent(
    systemPrompt: string,
    userPrompt: string,
    mediaParts?: readonly IAiMediaPart[],
  ): Promise<string | null> {
    const endpoint = this.buildEndpointUrl();
    const parts: Array<Record<string, unknown>> = [{ text: userPrompt }];
    for (const media of mediaParts ?? []) {
      if (media.mimeType && media.dataBase64) {
        parts.push({
          inlineData: {
            mimeType: media.mimeType,
            data: media.dataBase64,
          },
        });
      }
    }

    const requestBody = JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts,
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.2,
      },
    });
    const effectiveTimeoutMs =
      parts.length > 1 ? Math.max(this.timeoutMs, MULTIMODAL_REQUEST_TIMEOUT_MS) : this.timeoutMs;

    for (let attempt = 0; attempt <= MAX_RETRY_ATTEMPTS; attempt += 1) {
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': this.apiKey,
          },
          body: requestBody,
          signal: AbortSignal.timeout(effectiveTimeoutMs),
        });

        if (!response.ok) {
          if (isRetryableStatus(response.status) && attempt < MAX_RETRY_ATTEMPTS) {
            await delay(this.retryDelayMs);
            continue;
          }
          this.logSafeWarning(
            `Gemini API вернул статус ${response.status} для модели ${this.modelName}; переключение на локальный эвристический анализатор`,
          );
          return null;
        }

        const payload: unknown = await response.json();
        const text = extractGeminiResponseText(payload);
        if (!text) {
          this.logSafeWarning(
            `Gemini API вернул пустой ответ для модели ${this.modelName}; переключение на локальный эвристический анализатор`,
          );
          return null;
        }

        return text;
      } catch (err: unknown) {
        if (attempt < MAX_RETRY_ATTEMPTS) {
          await delay(this.retryDelayMs);
          continue;
        }
        const reason = err instanceof Error ? err.message : String(err);
        this.logSafeWarning(
          `Сбой обращения к Gemini API (${this.modelName}): ${reason}; переключение на локальный эвристический анализатор`,
        );
        return null;
      }
    }

    return null;
  }

  private logSafeWarning(message: string): void {
    const sanitized =
      this.apiKey.length > 0 ? message.split(this.apiKey).join('[REDACTED]') : message;
    this.logger.warn(sanitized, LOG_CONTEXT);
  }
}
