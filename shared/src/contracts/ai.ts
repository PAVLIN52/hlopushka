/** Белый список поддерживаемых моделей Gemini (защита от произвольных путей/SSRF). */
export const ALLOWED_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3-flash-preview',
  'gemini-3.1-flash-lite',
  'gemini-3.1-pro-preview',
] as const;

/** Допустимая модель Gemini из белого списка. */
export type AllowedGeminiModel = (typeof ALLOWED_GEMINI_MODELS)[number];

/** Активный режим работы ИИ-анализа в студии. */
export type StudioAiMode = 'studio_key' | 'server_fallback' | 'heuristic';

/** Статус подключения ИИ-анализа студии (API-ключ никогда не отдаётся, только маска `...XXXX`). */
export interface StudioAiStatusDto {
  connected: boolean;
  mode: StudioAiMode;
  model: string;
  keyHint: string | null;
  connectedAt: string | null;
  availableModels: readonly AllowedGeminiModel[];
}

/** Тело запроса на привязку собственного Gemini API-ключа студии (BYOK). */
export interface UpsertStudioAiKeyDto {
  apiKey: string;
  model?: AllowedGeminiModel;
}
