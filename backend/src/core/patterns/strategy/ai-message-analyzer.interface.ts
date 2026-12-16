import type { TaskType } from '@hlopushka/shared';

/** Краткое описание активного проекта студии для сопоставления ИИ-стратегией. */
export interface IAiProjectCandidate {
  readonly id: string;
  readonly title: string;
}

/** Сообщение из Telegram-переписки, передаваемое на разбор. */
export interface IAiSourceMessage {
  readonly senderName: string;
  readonly text: string;
  readonly attachmentNames?: readonly string[];
  readonly sentAt?: string;
}

/** Медиа-вложение (изображение/скриншот или голосовое), передаваемое мультимодальной модели. */
export interface IAiMediaPart {
  readonly mimeType: string;
  readonly dataBase64: string;
  readonly fileName?: string;
}

/** Входные данные для ИИ-анализа фрагмента переписки или пересланного сообщения. */
export interface IAiMessageAnalysisInput {
  readonly messages: readonly IAiSourceMessage[];
  readonly projects: readonly IAiProjectCandidate[];
  /** Необязательная подсказка названия проекта из команды (`/add Артленд`). */
  readonly projectHint?: string;
  /** Прикреплённые изображения (скриншоты писем, правок) и аудио для мультимодального анализа. */
  readonly mediaParts?: readonly IAiMediaPart[];
}

/** Структурированный результат разбора переписки для создания карточки в «Пачке». */
export interface IAiMessageAnalysisResult {
  readonly title: string;
  readonly summary: string;
  readonly suggestedProjectId: string | null;
  readonly suggestedTaskType: TaskType;
  readonly suggestedDeadline: Date | null;
}

/**
 * Контракт стратегии анализа входящих сообщений (паттерн Strategy, принцип V).
 *
 * Скрывает выбор конкретного провайдера (Gemini API или локальный эвристический
 * анализатор) от доменной логики Telegram-модуля и почтового воркера.
 */
export interface IAiMessageAnalyzer {
  /** Идентификатор активного провайдера (`gemini` или `heuristic`). */
  readonly providerName: 'gemini' | 'heuristic';
  /** Имя используемой модели (например `gemini-2.5-flash` или `local-heuristic`). */
  readonly modelName: string;
  /** Анализирует сообщения и возвращает структурированный черновик карточки. */
  analyze(input: IAiMessageAnalysisInput): Promise<IAiMessageAnalysisResult>;
}
