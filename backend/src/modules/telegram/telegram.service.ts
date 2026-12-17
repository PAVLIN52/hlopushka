import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

import { Inject, Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { TelegramLinkKind } from '@prisma/client';

import {
  InboxSource,
  InboxStatus,
  Stage,
  StorageProvider,
  StudioRole,
  StudioTelegramStatusDto,
  TaskType,
  TelegramLinkCodeDto,
  TelegramUserStatusDto,
} from '@hlopushka/shared';

import {
  AccessDeniedException,
  ConflictException,
  ErrorCodes,
  NotFoundException,
} from '@/core/exceptions';
import { BoardEventBus } from '@/core/patterns/observer';
import { AppLogger } from '@/core/patterns/singleton';
import type {
  IAiMediaPart,
  IAiMessageAnalyzer,
  IAiSourceMessage,
} from '@/core/patterns/strategy/ai-message-analyzer.interface';

import { APP_CONFIG, AppConfig } from '@/config/app.config';
import type { IStorageProvider } from '@/infrastructure/storage';
import {
  ITelegramCallbackQuery,
  ITelegramClient,
  ITelegramFromUser,
  ITelegramInlineButton,
  ITelegramInlineKeyboardMarkup,
  ITelegramMessage,
  ITelegramStoredFileDescriptor,
  ITelegramUpdate,
  TELEGRAM_CLIENT,
} from '@/infrastructure/telegram/telegram-client.interface';

import { AiService } from '@/modules/ai/ai.service';
import { AttachmentsRepository } from '@/modules/attachments/attachments.repository';
import { InboxRepository } from '@/modules/inbox/inbox.repository';
import { InboxService } from '@/modules/inbox/inbox.service';
import { IResolvedStorageProvider, StorageService } from '@/modules/storage/storage.service';

import {
  IProjectMemberTelegramInfo,
  IProjectTaskSummary,
  IStudioProjectSummary,
  ITelegramPendingDraftRecord,
  IUserTelegramProfile,
  TelegramRepository,
} from './telegram.repository';

const LOG_CONTEXT = 'TelegramService';
const LINK_CODE_TTL_MS = 15 * 60 * 1000;
const BUFFER_TTL_MS = 24 * 60 * 60 * 1000;
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_BUFFER_FETCH_COUNT = 20;
const MAX_PICKER_PROJECTS = 20;
const MAX_PICKER_TASKS = 40;
const TASKS_PER_PICKER_PAGE = 8;
const DEFAULT_PRIVATE_BATCH_DEBOUNCE_MS = 1500;
const MAX_PRIVATE_BATCH_MESSAGES = 20;
const POLLING_TIMEOUT_SECONDS = 25;
const POLLING_ERROR_BACKOFF_MS = 3000;
const TELEGRAM_SUBFOLDER = 'Telegram';
const TASKS_STORAGE_SUBFOLDER = 'Задачи';
const DEFAULT_MIME_TYPE = 'application/octet-stream';
const EXTERNAL_LINK_MIME_TYPE = 'text/uri-list';
const MAX_FILE_NAME_LENGTH = 255;
const MAX_MIME_TYPE_LENGTH = 150;
const MAX_AI_MEDIA_PARTS = 4;
const MAX_AI_MEDIA_BYTES = 8 * 1024 * 1024;
const SUPPORTED_AI_MEDIA_MIMES = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'audio/x-m4a',
]);
const MAX_EXTERNAL_URL_LENGTH = 1000;
const AI_RATE_LIMIT_WINDOW_MS = 60_000;
const AI_USER_RATE_LIMIT_MAX = 15;
const AI_STUDIO_RATE_LIMIT_MAX = 40;
const NOTIFY_RATE_LIMIT_WINDOW_MS = 60_000;
const NOTIFY_ACTOR_RATE_LIMIT_MAX = 5;
const MAX_RATE_LIMIT_KEYS = 10_000;

const COMMAND_PATTERN = /^\/([a-zA-Z0-9_]+)(?:@([a-zA-Z0-9_]+))?(?:\s+([\s\S]*))?$/;
const LEADING_COUNT_PATTERN = /^(\d+)(?:\s+([\s\S]+))?$/;
const URL_IN_TEXT_PATTERN = /https?:\/\/[^\s<>"']+/gi;
const TRAILING_URL_PUNCTUATION_PATTERN = /[.,;!?)\]>"']+$/;

const TASK_TYPE_LABELS: Readonly<Record<TaskType, string>> = {
  [TaskType.SHOOTING]: 'Съёмка',
  [TaskType.EDITING]: 'Монтаж',
  [TaskType.COLOR]: 'Цвет',
  [TaskType.SOUND]: 'Звук',
  [TaskType.GRAPHICS]: 'Графика',
  [TaskType.OTHER]: 'Другое',
};

const STAGE_ICONS: Readonly<Record<Stage, string>> = {
  [Stage.TODO]: '⚪',
  [Stage.IN_PROGRESS]: '🔵',
  [Stage.REVISIONS]: '🟠',
  [Stage.DONE]: '🟢',
};

const STAGE_LABELS: Readonly<Record<Stage, string>> = {
  [Stage.TODO]: 'К выполнению',
  [Stage.IN_PROGRESS]: 'В работе',
  [Stage.REVISIONS]: 'Правки',
  [Stage.DONE]: 'Готово',
};

/** Цель привязки вложений и ссылок, переносимых из черновика Telegram. */
type DraftAttachmentTarget =
  | { readonly kind: 'inbox'; readonly inboxItemId: string }
  | { readonly kind: 'task'; readonly taskId: string };

/** Разобранная бот-команда из текста сообщения Telegram. */
interface IParsedBotCommand {
  readonly name: string;
  readonly mentionedBot: string | null;
  readonly args: string;
}

/** Собранные для ИИ-разбора исходные сообщения, файлы и подсказка проекта. */
interface ICollectedAddPayload {
  readonly messages: IAiSourceMessage[];
  readonly files: ITelegramStoredFileDescriptor[];
  readonly projectHint?: string;
}

/** Накопленный пакет последовательных личных сообщений (пересылки, медиаальбомы). */
interface IPrivateMessageBatch {
  readonly firstMessage: ITelegramMessage;
  readonly messages: IAiSourceMessage[];
  readonly files: ITelegramStoredFileDescriptor[];
  timer: ReturnType<typeof setTimeout> | null;
}

/** Возвращает человекочитаемое название внешней ссылки по домену. */
function resolveExternalUrlName(hostname: string): string {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'drive.google.com') return 'Google Диск';
  if (host === 'docs.google.com') return 'Google Документы';
  if (host.startsWith('disk.yandex.')) return 'Яндекс Диск';
  if (host === 'frame.io' || host.endsWith('.frame.io')) return 'Frame.io';
  return hostname.slice(0, MAX_FILE_NAME_LENGTH);
}

/** Извлекает уникальные `http://` и `https://` ссылки из текста и подбирает понятные названия. */
export function extractUrlsFromText(text: string): Array<{ url: string; name: string }> {
  if (!text) return [];
  const matches = text.match(URL_IN_TEXT_PATTERN);
  if (!matches) return [];

  const seen = new Set<string>();
  const results: Array<{ url: string; name: string }> = [];

  for (const raw of matches) {
    const cleaned = raw.replace(TRAILING_URL_PUNCTUATION_PATTERN, '');
    if (!cleaned) continue;

    let parsed: URL;
    try {
      parsed = new URL(cleaned);
    } catch {
      continue;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      continue;
    }

    const normalizedUrl = parsed.toString();
    if (normalizedUrl.length > MAX_EXTERNAL_URL_LENGTH || seen.has(normalizedUrl)) {
      continue;
    }

    seen.add(normalizedUrl);
    results.push({
      url: normalizedUrl,
      name: resolveExternalUrlName(parsed.hostname),
    });
  }

  return results;
}

/** Проверяет, является ли summary пустым или дословным дубликатом заголовка (включая `Sender: Title`). */
function isRedundantSummary(
  summary: string | null | undefined,
  title: string,
  sender: string | null | undefined,
): boolean {
  const normalizedSummary = (summary ?? '').trim().toLowerCase();
  if (normalizedSummary.length === 0) return true;

  const normalizedTitle = title.trim().toLowerCase();
  if (normalizedSummary === normalizedTitle) return true;

  const normalizedSender = (sender ?? '').trim().toLowerCase();
  if (normalizedSender.length > 0 && normalizedSummary === `${normalizedSender}: ${normalizedTitle}`) {
    return true;
  }

  return false;
}

/** Форматирует отображаемое имя пользователя Telegram. */
function formatTelegramUser(user?: ITelegramFromUser): string {
  if (!user) return 'Участник';
  const fullName = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  if (fullName.length > 0) {
    return user.username ? `${fullName} (@${user.username})` : fullName;
  }
  if (user.username) return `@${user.username}`;
  return `Telegram #${user.id}`;
}

/** Определяет автора сообщения (учитывая пересланные сообщения от клиентов). */
function formatMessageAuthor(message: ITelegramMessage): string {
  if (message.forward_from) return formatTelegramUser(message.forward_from);
  if (message.forward_sender_name?.trim()) return message.forward_sender_name.trim();
  return formatTelegramUser(message.from);
}

/** Преобразует Unix-метку Telegram (секунды) в `Date`. */
function toDateFromUnix(unixSeconds?: number): Date {
  return unixSeconds ? new Date(unixSeconds * 1000) : new Date();
}

/** Извлекает список файловых вложений из сообщения Telegram. */
function extractTelegramAttachments(message: ITelegramMessage): ITelegramStoredFileDescriptor[] {
  const files: ITelegramStoredFileDescriptor[] = [];

  if (message.document) {
    files.push({
      fileId: message.document.file_id,
      fileName: message.document.file_name?.trim() || 'document',
      mimeType: message.document.mime_type?.trim() || DEFAULT_MIME_TYPE,
      fileSize: message.document.file_size ?? 0,
    });
  }

  if (message.video) {
    files.push({
      fileId: message.video.file_id,
      fileName: message.video.file_name?.trim() || 'video.mp4',
      mimeType: message.video.mime_type?.trim() || 'video/mp4',
      fileSize: message.video.file_size ?? 0,
    });
  }

  if (message.audio) {
    files.push({
      fileId: message.audio.file_id,
      fileName: message.audio.file_name?.trim() || 'audio.mp3',
      mimeType: message.audio.mime_type?.trim() || 'audio/mpeg',
      fileSize: message.audio.file_size ?? 0,
    });
  }

  if (message.voice) {
    files.push({
      fileId: message.voice.file_id,
      fileName: message.voice.file_name?.trim() || 'voice.ogg',
      mimeType: message.voice.mime_type?.trim() || 'audio/ogg',
      fileSize: message.voice.file_size ?? 0,
    });
  }

  if (message.photo && message.photo.length > 0) {
    let largest = message.photo[0];
    if (largest) {
      for (const candidate of message.photo) {
        const candidateScore = candidate.file_size ?? candidate.width * candidate.height;
        const largestScore = largest.file_size ?? largest.width * largest.height;
        if (candidateScore >= largestScore) {
          largest = candidate;
        }
      }
      files.push({
        fileId: largest.file_id,
        fileName: `photo_${message.message_id}.jpg`,
        mimeType: 'image/jpeg',
        fileSize: largest.file_size ?? 0,
      });
    }
  }

  return files;
}

/** Разбирает команду вида `/add@hlopushka_bot 5 Артленд`. */
function parseBotCommand(text: string): IParsedBotCommand | null {
  const match = COMMAND_PATTERN.exec(text);
  const commandName = match?.[1];
  if (!match || !commandName) return null;
  return {
    name: commandName.toLowerCase(),
    mentionedBot: match[2] ? match[2].toLowerCase() : null,
    args: (match[3] ?? '').trim(),
  };
}

/** Очищает имя файла от управляющих символов и разделителей пути. */
function sanitizeFileName(rawName: string): string {
  const cleaned = rawName
    .replace(/[\r\n\0]+/g, ' ')
    .replace(/^.*[/\\]/, '')
    .trim()
    .slice(0, MAX_FILE_NAME_LENGTH);
  return cleaned.length > 0 ? cleaned : 'telegram_file';
}

/** Очищает MIME-тип от переводов строк и ограничивает длину. */
function sanitizeMimeType(rawMime: string): string {
  const cleaned = rawMime.replace(/[\r\n\0]+/g, '').trim().slice(0, MAX_MIME_TYPE_LENGTH);
  return cleaned.length > 0 ? cleaned : DEFAULT_MIME_TYPE;
}

/** Укорачивает подпись кнопки для компактного отображения в Telegram. */
function truncateLabel(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
}

/** Форматирует дату дедлайна для карточки черновика в Telegram. */
function formatDeadlineDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Форматирует дату в формате `DD.MM.YYYY` (UTC) для блока дополнения задачи из Telegram. */
function formatDateDdMmYyyy(date: Date): string {
  const day = String(date.getUTCDate()).padStart(2, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const year = date.getUTCFullYear();
  return `${day}.${month}.${year}`;
}

/** Извлекает содержательный текст черновика для дописывания в описание существующей задачи. */
function extractDraftAppendBody(draft: ITelegramPendingDraftRecord): string | null {
  const summary = draft.summary?.trim() ?? '';
  const rawText = draft.rawText?.trim() ?? '';
  const title = draft.title.trim();

  if (summary.length > 0 && rawText.length > 0) {
    if (
      summary.toLowerCase() === rawText.toLowerCase() ||
      rawText.toLowerCase().includes(summary.toLowerCase())
    ) {
      return rawText;
    }
    return `${summary}\n\n${rawText}`;
  }
  if (summary.length > 0) return summary;
  if (rawText.length > 0) return rawText;
  if (title.length > 0 && (draft.files.length === 0 || title !== 'Материал из Telegram')) {
    return title;
  }
  return null;
}

/** Формирует аккуратный блок дополнения задачи из Telegram с датой и отправителем. */
function buildTaskAppendNoteBlock(
  draft: ITelegramPendingDraftRecord,
  now: Date = new Date(),
): string | null {
  const body = extractDraftAppendBody(draft);
  if (!body) return null;

  const dateLabel = formatDateDdMmYyyy(now);
  const sender = draft.sender?.trim();
  const meta = sender ? `${dateLabel}, ${sender}` : dateLabel;
  return `--- Дополнение из Telegram (${meta}) ---\n${body}`;
}

/** Пауза с немедленным прерыванием по `AbortSignal` (без утечки таймеров, принцип IV). */
function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Ограниченный по памяти скользящий лимитер запросов (sliding window). */
class BoundedSlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly windowMs: number,
    private readonly maxRequests: number,
    private readonly maxKeys: number = MAX_RATE_LIMIT_KEYS,
  ) {}

  /** Проверяет, допускается ли ещё один запрос для `key` без фиксации. */
  public canAccept(key: string, now: number = Date.now()): boolean {
    return this.pruneKey(key, now).length < this.maxRequests;
  }

  /** Фиксирует выполненный запрос для `key`, ограничивая максимальный размер карты. */
  public record(key: string, now: number = Date.now()): void {
    const timestamps = this.pruneKey(key, now);
    if (!this.hits.has(key) && this.hits.size >= this.maxKeys) {
      this.evictExpiredOrOldest(now);
    }
    timestamps.push(now);
    this.hits.set(key, timestamps);
  }

  /** Атомарно проверяет и фиксирует запрос; возвращает `false` при превышении лимита. */
  public tryConsume(key: string, now: number = Date.now()): boolean {
    if (!this.canAccept(key, now)) {
      return false;
    }
    this.record(key, now);
    return true;
  }

  /** Очищает все накопленные окна (принцип IV). */
  public clear(): void {
    this.hits.clear();
  }

  private pruneKey(key: string, now: number): number[] {
    const existing = this.hits.get(key);
    if (!existing) return [];
    const cutoff = now - this.windowMs;
    const active = existing.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      this.hits.delete(key);
      return [];
    }
    if (active.length !== existing.length) {
      this.hits.set(key, active);
    }
    return active;
  }

  private evictExpiredOrOldest(now: number): void {
    const cutoff = now - this.windowMs;
    for (const [key, timestamps] of this.hits.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.hits.delete(key);
      } else if (active.length !== timestamps.length) {
        this.hits.set(key, active);
      }
    }
    if (this.hits.size >= this.maxKeys) {
      const oldestKey = this.hits.keys().next().value;
      if (oldestKey !== undefined) {
        this.hits.delete(oldestKey);
      }
    }
  }
}

/**
 * Оркестратор интеграции Telegram: привязка личных аккаунтов и групповых чатов,
 * буферизация сообщений, командный ИИ-разбор `/add` (Strategy `IAiMessageAnalyzer`),
 * обработка inline-кнопок, перекладка файлов в облако студии и long-polling в dev-режиме.
 */
@Injectable()
export class TelegramService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = AppLogger.getInstance();
  private readonly privateBatches = new Map<string, IPrivateMessageBatch>();
  private readonly aiUserLimiter = new BoundedSlidingWindowLimiter(
    AI_RATE_LIMIT_WINDOW_MS,
    AI_USER_RATE_LIMIT_MAX,
  );
  private readonly aiStudioLimiter = new BoundedSlidingWindowLimiter(
    AI_RATE_LIMIT_WINDOW_MS,
    AI_STUDIO_RATE_LIMIT_MAX,
  );
  private readonly notifyActorLimiter = new BoundedSlidingWindowLimiter(
    NOTIFY_RATE_LIMIT_WINDOW_MS,
    NOTIFY_ACTOR_RATE_LIMIT_MAX,
  );
  private privateBatchDebounceMs: number;
  private pollingAbortController: AbortController | null = null;
  private pollingTask: Promise<void> | null = null;
  private cachedBotUsername: string | null = null;
  private disposed = false;

  constructor(
    private readonly repo: TelegramRepository,
    @Inject(TELEGRAM_CLIENT) private readonly telegram: ITelegramClient,
    private readonly aiService: AiService,
    private readonly inboxRepo: InboxRepository,
    private readonly inboxService: InboxService,
    private readonly attachmentsRepo: AttachmentsRepository,
    private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() private readonly boardEvents?: BoardEventBus,
  ) {
    this.privateBatchDebounceMs = this.telegram.isConfigured()
      ? DEFAULT_PRIVATE_BATCH_DEBOUNCE_MS
      : 0;
  }

  /** Задаёт окно склейки последовательных сообщений в личном чате (мс; `0` отключает задержку). */
  public setPrivateBatchDebounceMs(ms: number): void {
    this.privateBatchDebounceMs = Math.max(0, ms);
  }

  /** Возвращает статус привязки личного Telegram-аккаунта текущего пользователя. */
  public async getMyStatus(userId: string): Promise<TelegramUserStatusDto> {
    const profile = await this.repo.findUserTelegram(userId);
    if (!profile) {
      throw new NotFoundException('Пользователь не найден', userId, ErrorCodes.USER_NOT_FOUND);
    }

    const botConfigured = this.telegram.isConfigured();
    const botUsername = await this.resolveBotUsername(botConfigured);

    return {
      linked: profile.telegramUserId !== null,
      telegramUsername: profile.telegramUsername,
      notificationsEnabled: profile.telegramNotificationsEnabled,
      botConfigured,
      botUsername,
    };
  }

  /** Выпускает одноразовый код привязки личного Telegram-аккаунта (TTL 15 мин). */
  public async createUserLinkCode(userId: string): Promise<TelegramLinkCodeDto> {
    const expiresAt = new Date(Date.now() + LINK_CODE_TTL_MS);
    const record = await this.repo.createLinkCode({
      kind: TelegramLinkKind.USER,
      userId,
      expiresAt,
    });
    const botUsername = await this.resolveBotUsername(this.telegram.isConfigured());

    return {
      code: record.code,
      command: `/start ${record.code}`,
      deepLinkUrl: botUsername ? `https://t.me/${botUsername}?start=${record.code}` : null,
      expiresAt: record.expiresAt.toISOString(),
    };
  }

  /** Переключает получение Telegram-уведомлений и возвращает обновлённый статус. */
  public async updateMyNotifications(
    userId: string,
    enabled: boolean,
  ): Promise<TelegramUserStatusDto> {
    await this.repo.setUserNotifications(userId, enabled);
    return this.getMyStatus(userId);
  }

  /** Отвязывает личный Telegram-аккаунт от профиля пользователя. */
  public async unlinkMyAccount(userId: string): Promise<void> {
    await this.repo.unlinkUserTelegram(userId);
  }

  /** Возвращает сводный статус Telegram-бота, активного ИИ-провайдера и чатов студии. */
  public async getStudioStatus(studioId: string): Promise<StudioTelegramStatusDto> {
    const [chats, analyzer] = await Promise.all([
      this.repo.findStudioChats(studioId),
      this.aiService.resolveAnalyzerForStudio(studioId),
    ]);
    const botConfigured = this.telegram.isConfigured();
    const botUsername = await this.resolveBotUsername(botConfigured);

    return {
      botConfigured,
      botUsername,
      aiProvider: analyzer.providerName,
      aiModel: analyzer.modelName,
      chats: chats.map((chat) => ({
        id: chat.id,
        studioId: chat.studioId,
        chatId: chat.chatId.toString(),
        title: chat.title,
        linkedBy: { id: chat.linkedBy.id, name: chat.linkedBy.name },
        createdAt: chat.createdAt.toISOString(),
      })),
    };
  }

  /** Выпускает одноразовый код привязки группового чата к студии (только `HEAD`, TTL 15 мин). */
  public async createStudioChatLinkCode(
    studioId: string,
    headUserId: string,
  ): Promise<TelegramLinkCodeDto> {
    const expiresAt = new Date(Date.now() + LINK_CODE_TTL_MS);
    const record = await this.repo.createLinkCode({
      kind: TelegramLinkKind.STUDIO_CHAT,
      userId: headUserId,
      studioId,
      expiresAt,
    });

    return {
      code: record.code,
      command: `/link ${record.code}`,
      deepLinkUrl: null,
      expiresAt: record.expiresAt.toISOString(),
    };
  }

  /** Отвязывает групповой Telegram-чат от студии. */
  public async unlinkStudioChat(studioId: string, chatLinkId: string): Promise<void> {
    await this.repo.deleteStudioChatLink(studioId, chatLinkId);
  }

  /**
   * Проверяет заголовок `X-Telegram-Bot-Api-Secret-Token` в constant-time по SHA-256
   * без утечки длины секрета. Никогда не использует fallback на `encryptionKey`.
   * При отсутствии `config.telegram.webhookSecret` или несовпадении бросает `AccessDeniedException` (403).
   */
  public verifyWebhookSecret(headerToken: string | undefined): void {
    const expectedSecret = this.config.telegram?.webhookSecret?.trim();
    if (!expectedSecret || !headerToken || headerToken.trim().length === 0) {
      throw new AccessDeniedException(
        'Неверный секретный токен Telegram webhook',
        null,
        ErrorCodes.TELEGRAM_WEBHOOK_FORBIDDEN,
      );
    }

    const providedHash = createHash('sha256').update(headerToken, 'utf8').digest();
    const expectedHash = createHash('sha256').update(expectedSecret, 'utf8').digest();

    if (!timingSafeEqual(providedHash, expectedHash)) {
      throw new AccessDeniedException(
        'Неверный секретный токен Telegram webhook',
        null,
        ErrorCodes.TELEGRAM_WEBHOOK_FORBIDDEN,
      );
    }
  }

  /** Главный диспетчер входящих апдейтов Telegram (Webhook и long polling). */
  public async handleUpdate(update: ITelegramUpdate): Promise<void> {
    if (update.callback_query) {
      await this.handleCallbackQuery(update.callback_query);
      return;
    }

    const message = update.message;
    if (!message || message.from?.is_bot) return;

    const rawText = (message.text ?? message.caption ?? '').trim();
    const attachments = extractTelegramAttachments(message);
    const parsedCommand = rawText.length > 0 ? parseBotCommand(rawText) : null;

    if (parsedCommand) {
      if (parsedCommand.mentionedBot) {
        const botUsername = await this.resolveBotUsername(this.telegram.isConfigured());
        if (botUsername && parsedCommand.mentionedBot !== botUsername.toLowerCase()) {
          return;
        }
      }

      if (parsedCommand.name === 'start') {
        await this.handleStartCommand(message, parsedCommand.args);
        return;
      }

      if (parsedCommand.name === 'link') {
        await this.handleLinkCommand(message, parsedCommand.args);
        return;
      }

      if (parsedCommand.name === 'add') {
        await this.handleAddCommand(message, parsedCommand.args, attachments, false);
        return;
      }

      if (parsedCommand.name === 'help') {
        await this.telegram.sendMessage({
          chatId: BigInt(message.chat.id),
          replyToMessageId: message.message_id,
          text:
            'Команды бота «Хлопушка»:\n' +
            '• /start <код> — привязать личный аккаунт\n' +
            '• /link <код> — привязать групповой чат к студии (только руководитель)\n' +
            '• /add (реплаем) — разобрать сообщение или файл в материалы\n' +
            '• /add N [проект] — разобрать последние N сообщений из буфера (1–20)\n' +
            '• Пересылка или сообщение в личку боту — мгновенный разбор',
        });
        return;
      }
    }

    if (message.chat.type === 'private') {
      if ((rawText.length > 0 || attachments.length > 0) && message.from) {
        if (this.privateBatchDebounceMs > 0) {
          await this.enqueuePrivateBatchMessage(message, rawText, attachments);
        } else {
          await this.handleAddCommand(message, rawText, attachments, true);
        }
      }
      return;
    }

    if (message.chat.type === 'group' || message.chat.type === 'supergroup') {
      await this.bufferGroupMessageIfLinked(message, rawText, attachments);
    }
  }

  /** Обрабатывает `/start <КОД>` — привязку личного Telegram-аккаунта пользователя (только в личке). */
  private async handleStartCommand(message: ITelegramMessage, args: string): Promise<void> {
    if (!message.from) return;

    if (message.chat.type !== 'private') {
      await this.telegram.sendMessage({
        chatId: BigInt(message.chat.id),
        replyToMessageId: message.message_id,
        text: '❌ Команду /start для привязки личного аккаунта нужно отправлять в личном чате с ботом.',
      });
      return;
    }

    const code = args.split(/\s+/)[0]?.trim() ?? '';
    if (code.length === 0) {
      await this.telegram.sendMessage({
        chatId: BigInt(message.chat.id),
        replyToMessageId: message.message_id,
        text:
          'Привет! Чтобы привязать Telegram к «Хлопушке», откройте настройки интеграций, ' +
          'сгенерируйте одноразовый код и отправьте сюда: /start <КОД>.',
      });
      return;
    }

    const telegramUserId = BigInt(message.from.id);
    const pendingCode = await this.repo.findValidLinkCode(code, TelegramLinkKind.USER);
    if (!pendingCode) {
      await this.telegram.sendMessage({
        chatId: BigInt(message.chat.id),
        replyToMessageId: message.message_id,
        text: '❌ Код привязки недействителен или истёк. Запросите новый код в «Хлопушке».',
      });
      return;
    }

    const existingOwner = await this.repo.findUserByTelegramId(telegramUserId);
    if (existingOwner && existingOwner.id !== pendingCode.userId) {
      await this.telegram.sendMessage({
        chatId: BigInt(message.chat.id),
        replyToMessageId: message.message_id,
        text:
          '❌ Этот Telegram-аккаунт уже привязан к другому профилю Хлопушки. ' +
          'Сначала отвяжите его в настройках старого аккаунта.',
      });
      return;
    }

    const consumed = await this.repo.consumeValidLinkCode(code, TelegramLinkKind.USER);
    if (!consumed) {
      await this.telegram.sendMessage({
        chatId: BigInt(message.chat.id),
        replyToMessageId: message.message_id,
        text: '❌ Код привязки недействителен или истёк. Запросите новый код в «Хлопушке».',
      });
      return;
    }

    try {
      const linkedUser = await this.repo.linkUserTelegram(
        consumed.userId,
        telegramUserId,
        message.from.username ?? null,
      );

      await this.telegram.sendMessage({
        chatId: BigInt(message.chat.id),
        replyToMessageId: message.message_id,
        text:
          `✅ Telegram привязан к аккаунту «${linkedUser.name}» в «Хлопушке»!\n\n` +
          'Теперь вы можете пересылать сообщения и файлы прямо сюда или вызывать /add в привязанных групповых чатах.',
      });
    } catch (error: unknown) {
      if (error instanceof ConflictException) {
        await this.telegram.sendMessage({
          chatId: BigInt(message.chat.id),
          replyToMessageId: message.message_id,
          text: `❌ ${error.message}`,
        });
        return;
      }
      throw error;
    }
  }

  /** Обрабатывает `/link <КОД>` — привязку группового чата к студии (только для `HEAD`). */
  private async handleLinkCommand(message: ITelegramMessage, args: string): Promise<void> {
    if (!message.from) return;

    if (message.chat.type !== 'group' && message.chat.type !== 'supergroup') {
      await this.telegram.sendMessage({
        chatId: BigInt(message.chat.id),
        replyToMessageId: message.message_id,
        text: '❌ Команду /link нужно отправлять в групповом чате, который вы хотите привязать к студии.',
      });
      return;
    }

    const code = args.split(/\s+/)[0]?.trim() ?? '';
    if (code.length === 0) {
      await this.telegram.sendMessage({
        chatId: BigInt(message.chat.id),
        replyToMessageId: message.message_id,
        text: 'Укажите одноразовый код из настроек интеграций студии: /link <КОД>.',
      });
      return;
    }

    const user = await this.repo.findUserByTelegramId(BigInt(message.from.id));
    if (!user) {
      await this.telegram.sendMessage({
        chatId: BigInt(message.chat.id),
        replyToMessageId: message.message_id,
        text: '❌ Сначала привяжите личный аккаунт командой /start <КОД> в личном чате с ботом.',
      });
      return;
    }

    const pendingCode = await this.repo.findValidLinkCode(code, TelegramLinkKind.STUDIO_CHAT);
    if (!pendingCode || !pendingCode.studioId) {
      await this.telegram.sendMessage({
        chatId: BigInt(message.chat.id),
        replyToMessageId: message.message_id,
        text: '❌ Код привязки чата недействителен или истёк. Запросите новый код в настройках студии.',
      });
      return;
    }

    const role = await this.repo.findUserStudioRole(pendingCode.studioId, user.id);
    if (role !== StudioRole.HEAD) {
      await this.telegram.sendMessage({
        chatId: BigInt(message.chat.id),
        replyToMessageId: message.message_id,
        text: '❌ Привязывать групповые чаты к студии может только руководитель студии.',
      });
      return;
    }

    const existingChat = await this.repo.findChatByTelegramChatId(BigInt(message.chat.id));
    if (existingChat && existingChat.studioId !== pendingCode.studioId) {
      await this.telegram.sendMessage({
        chatId: BigInt(message.chat.id),
        replyToMessageId: message.message_id,
        text:
          '❌ Этот чат уже привязан к другой студии. ' +
          'Сначала отвяжите его в настройках прежней студии.',
      });
      return;
    }

    const consumed = await this.repo.consumeValidLinkCode(code, TelegramLinkKind.STUDIO_CHAT);
    if (!consumed || !consumed.studioId) {
      await this.telegram.sendMessage({
        chatId: BigInt(message.chat.id),
        replyToMessageId: message.message_id,
        text: '❌ Код привязки уже использован или истёк. Запросите новый код.',
      });
      return;
    }

    const chatTitle = message.chat.title?.trim() || `Чат ${message.chat.id}`;
    try {
      const chatLink = await this.repo.upsertStudioChatLink({
        studioId: consumed.studioId,
        chatId: BigInt(message.chat.id),
        title: chatTitle,
        linkedById: user.id,
      });

      await this.telegram.sendMessage({
        chatId: BigInt(message.chat.id),
        replyToMessageId: message.message_id,
        text:
          `✅ Чат привязан к студии «${chatLink.studioName}»! ` +
          'Используйте /add реплаем или /add 5 для отправки материалов.',
      });
    } catch (error: unknown) {
      if (error instanceof ConflictException || error instanceof AccessDeniedException) {
        await this.telegram.sendMessage({
          chatId: BigInt(message.chat.id),
          replyToMessageId: message.message_id,
          text: `❌ ${error.message}`,
        });
        return;
      }
      throw error;
    }
  }

  /**
   * Сохраняет обычное (некомандное) сообщение в кольцевой буфер привязанного группового чата.
   * ИИ-анализ при этом НИКОГДА не вызывается.
   */
  private async bufferGroupMessageIfLinked(
    message: ITelegramMessage,
    rawText: string,
    attachments: readonly ITelegramStoredFileDescriptor[],
  ): Promise<void> {
    if (rawText.length === 0 && attachments.length === 0) return;

    const chatId = BigInt(message.chat.id);
    const linkedChat = await this.repo.findChatByTelegramChatId(chatId);
    if (!linkedChat) return;

    const sentAt = toDateFromUnix(message.date);
    await this.repo.appendBufferedMessage({
      chatId,
      messageId: message.message_id,
      senderName: formatMessageAuthor(message),
      senderTelegramId: message.from ? BigInt(message.from.id) : null,
      text: rawText,
      attachments,
      sentAt,
      expiresAt: new Date(Date.now() + BUFFER_TTL_MS),
    });
  }

  /** Накапливает последовательные личные сообщения/пересылки в один пакет с debounce. */
  private async enqueuePrivateBatchMessage(
    message: ITelegramMessage,
    rawText: string,
    attachments: readonly ITelegramStoredFileDescriptor[],
  ): Promise<void> {
    if (!message.from) return;

    const key = `${message.chat.id}:${message.from.id}`;
    const sourceMessage: IAiSourceMessage = {
      senderName: formatMessageAuthor(message),
      text: rawText,
      attachmentNames: attachments.map((file) => file.fileName),
      sentAt: toDateFromUnix(message.date).toISOString(),
    };

    let batch = this.privateBatches.get(key);
    if (!batch) {
      batch = {
        firstMessage: message,
        messages: [],
        files: [],
        timer: null,
      };
      this.privateBatches.set(key, batch);
    }

    batch.messages.push(sourceMessage);
    batch.files.push(...attachments);

    if (batch.timer !== null) {
      clearTimeout(batch.timer);
      batch.timer = null;
    }

    if (batch.messages.length >= MAX_PRIVATE_BATCH_MESSAGES) {
      this.privateBatches.delete(key);
      await this.flushPrivateBatch(batch);
      return;
    }

    const scheduledBatch = batch;
    const timer = setTimeout(() => {
      const current = this.privateBatches.get(key);
      if (!current || current !== scheduledBatch) return;
      current.timer = null;
      this.privateBatches.delete(key);
      void this.flushPrivateBatch(current);
    }, this.privateBatchDebounceMs);

    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    scheduledBatch.timer = timer;
  }

  /** Сбрасывает накопленный пакет личных сообщений в единый ИИ-разбор и карточку черновика. */
  private async flushPrivateBatch(batch: IPrivateMessageBatch): Promise<void> {
    const message = batch.firstMessage;
    if (!message.from) return;

    try {
      const chatId = BigInt(message.chat.id);
      const user = await this.repo.findUserByTelegramId(BigInt(message.from.id));
      if (!user) {
        await this.telegram.sendMessage({
          chatId,
          replyToMessageId: message.message_id,
          text:
            '❌ Ваш Telegram не привязан к аккаунту «Хлопушки». ' +
            'Получите код в разделе интеграций и отправьте /start <КОД>.',
        });
        return;
      }

      const studioContext = await this.resolveStudioContextForMessage(message, user);
      if (!studioContext) return;

      await this.createAndSendDraft(message, user, studioContext, {
        messages: batch.messages,
        files: batch.files,
      });
    } catch (error: unknown) {
      this.logger.error(
        `Ошибка обработки пакета личных сообщений Telegram (chat ${message.chat.id}): ${
          error instanceof Error ? error.message : String(error)
        }`,
        LOG_CONTEXT,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  /** Обрабатывает `/add` (в группе или личке) и прямые сообщения/пересылки в личку боту. */
  private async handleAddCommand(
    message: ITelegramMessage,
    argsOrText: string,
    attachments: readonly ITelegramStoredFileDescriptor[],
    isDirectPrivateMessage: boolean,
  ): Promise<void> {
    if (!message.from) return;

    const chatId = BigInt(message.chat.id);
    const user = await this.repo.findUserByTelegramId(BigInt(message.from.id));
    if (!user) {
      await this.telegram.sendMessage({
        chatId,
        replyToMessageId: message.message_id,
        text:
          '❌ Ваш Telegram не привязан к аккаунту «Хлопушки». ' +
          'Получите код в разделе интеграций и отправьте /start <КОД>.',
      });
      return;
    }

    const studioContext = await this.resolveStudioContextForMessage(message, user);
    if (!studioContext) return;

    const collected = await this.collectSourceMessages(
      message,
      argsOrText,
      attachments,
      isDirectPrivateMessage,
    );

    if (collected.messages.length === 0) {
      await this.telegram.sendMessage({
        chatId,
        replyToMessageId: message.message_id,
        text:
          'ℹ️ Нет сообщений для разбора. Ответьте командой /add на нужное сообщение, ' +
          'укажите количество сообщений (/add 5) или напишите текст после /add.',
      });
      return;
    }

    await this.createAndSendDraft(message, user, studioContext, collected);
  }

  /** Выполняет ИИ-анализ собранного пакета сообщений, сохраняет черновик и отправляет карточку. */
  private async createAndSendDraft(
    message: ITelegramMessage,
    user: IUserTelegramProfile,
    studioContext: { studioId: string; role: StudioRole },
    collected: ICollectedAddPayload,
  ): Promise<void> {
    const chatId = BigInt(message.chat.id);
    const now = Date.now();
    if (
      !this.aiUserLimiter.canAccept(user.id, now) ||
      !this.aiStudioLimiter.canAccept(studioContext.studioId, now)
    ) {
      await this.telegram.sendMessage({
        chatId,
        replyToMessageId: message.message_id,
        text: '⏳ Слишком много запросов на разбор материалов. Пожалуйста, подождите минуту и попробуйте снова.',
      });
      return;
    }
    this.aiUserLimiter.record(user.id, now);
    this.aiStudioLimiter.record(studioContext.studioId, now);

    const [projects, analyzer] = await Promise.all([
      this.repo.findAccessibleStudioProjects(studioContext.studioId, user.id, studioContext.role),
      this.aiService.resolveAnalyzerForStudio(studioContext.studioId),
    ]);
    const mediaParts = await this.collectMediaPartsForAi(collected.files, analyzer.providerName);
    const analysis = await analyzer.analyze({
      messages: collected.messages,
      projects,
      ...(collected.projectHint ? { projectHint: collected.projectHint } : {}),
      ...(mediaParts.length > 0 ? { mediaParts } : {}),
    });

    const suggestedProject = analysis.suggestedProjectId
      ? (projects.find((project) => project.id === analysis.suggestedProjectId) ?? null)
      : null;

    const rawText = collected.messages
      .map((item) => {
        const body =
          item.text.trim().length > 0
            ? item.text.trim()
            : item.attachmentNames && item.attachmentNames.length > 0
              ? `[файлы: ${item.attachmentNames.join(', ')}]`
              : '';
        return body.length > 0 ? `${item.senderName}: ${body}` : item.senderName;
      })
      .join('\n');

    const uniqueSenders = [...new Set(collected.messages.map((item) => item.senderName))];
    const sender = uniqueSenders.join(', ').slice(0, 200) || null;

    const draft = await this.repo.createDraft({
      studioId: studioContext.studioId,
      chatId,
      replyMessageId: message.message_id,
      createdByUserId: user.id,
      suggestedProjectId: suggestedProject?.id ?? null,
      title: analysis.title.trim().slice(0, 200) || 'Материал из Telegram',
      summary: analysis.summary.trim() || null,
      rawText: rawText.trim() || null,
      sender,
      suggestedTaskType: analysis.suggestedTaskType,
      suggestedDeadline: analysis.suggestedDeadline,
      files: collected.files,
      expiresAt: new Date(Date.now() + DRAFT_TTL_MS),
    });

    await this.telegram.sendMessage({
      chatId,
      replyToMessageId: message.message_id,
      text: this.formatDraftCard(draft, suggestedProject?.title ?? null, studioContext.role),
      replyMarkup: this.buildDraftKeyboard(draft, suggestedProject?.title ?? null, studioContext.role),
    });
  }

  /** Загружает до 4 изображений/голосовых (до 8 МБ) для мультимодального разбора в Gemini. */
  private async collectMediaPartsForAi(
    files: readonly ITelegramStoredFileDescriptor[],
    providerName: IAiMessageAnalyzer['providerName'],
  ): Promise<IAiMediaPart[]> {
    if (!this.telegram.isConfigured() || providerName !== 'gemini' || files.length === 0) {
      return [];
    }

    const candidates = files
      .filter((file) => {
        const mime = file.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
        // При неизвестном размере (`fileSize <= 0`) лимит всё равно строго проверяется в `downloadFile`.
        const exceedsKnownLimit = file.fileSize > MAX_AI_MEDIA_BYTES;
        return SUPPORTED_AI_MEDIA_MIMES.has(mime) && !exceedsKnownLimit;
      })
      .slice(0, MAX_AI_MEDIA_PARTS);

    const parts: IAiMediaPart[] = [];
    for (const file of candidates) {
      try {
        const downloaded = await this.telegram.downloadFile(file.fileId, {
          maxBytes: MAX_AI_MEDIA_BYTES,
        });
        if (downloaded.sizeBytes > 0 && downloaded.sizeBytes <= MAX_AI_MEDIA_BYTES) {
          parts.push({
            mimeType: file.mimeType.split(';')[0]?.trim().toLowerCase() || 'image/jpeg',
            dataBase64: downloaded.buffer.toString('base64'),
            fileName: file.fileName,
          });
        }
      } catch (error: unknown) {
        this.logger.warn(
          `Не удалось скачать вложение ${file.fileName} для мультимодального ИИ-анализа: ${
            error instanceof Error ? error.message : String(error)
          }`,
          LOG_CONTEXT,
        );
      }
    }
    return parts;
  }

  /** Определяет студию и роль отправителя для группового или личного сообщения. */
  private async resolveStudioContextForMessage(
    message: ITelegramMessage,
    user: IUserTelegramProfile,
  ): Promise<{ studioId: string; role: StudioRole } | null> {
    const chatId = BigInt(message.chat.id);

    if (message.chat.type === 'private') {
      const studios = await this.repo.findUserStudios(user.id);
      const firstStudio = studios[0];
      if (!firstStudio) {
        await this.telegram.sendMessage({
          chatId,
          replyToMessageId: message.message_id,
          text: '❌ Вы не состоите ни в одной студии в «Хлопушке».',
        });
        return null;
      }
      return { studioId: firstStudio.id, role: firstStudio.role };
    }

    const linkedChat = await this.repo.findChatByTelegramChatId(chatId);
    if (!linkedChat) {
      await this.telegram.sendMessage({
        chatId,
        replyToMessageId: message.message_id,
        text: '❌ Этот чат не привязан к студии. Руководитель может привязать его командой /link <КОД>.',
      });
      return null;
    }

    const role = await this.repo.findUserStudioRole(linkedChat.studioId, user.id);
    if (!role) {
      await this.telegram.sendMessage({
        chatId,
        replyToMessageId: message.message_id,
        text: `❌ У вас нет доступа к студии «${linkedChat.studioName}».`,
      });
      return null;
    }

    return { studioId: linkedChat.studioId, role };
  }

  /** Собирает сообщения и файлы для ИИ-разбора из reply, буфера `/add N` или самого сообщения. */
  private async collectSourceMessages(
    message: ITelegramMessage,
    argsOrText: string,
    attachments: readonly ITelegramStoredFileDescriptor[],
    isDirectPrivateMessage: boolean,
  ): Promise<ICollectedAddPayload> {
    if (isDirectPrivateMessage) {
      return {
        messages: [
          {
            senderName: formatMessageAuthor(message),
            text: argsOrText,
            attachmentNames: attachments.map((file) => file.fileName),
            sentAt: toDateFromUnix(message.date).toISOString(),
          },
        ],
        files: [...attachments],
      };
    }

    if (message.reply_to_message) {
      const replied = message.reply_to_message;
      const repliedText = (replied.text ?? replied.caption ?? '').trim();
      const repliedFiles = extractTelegramAttachments(replied);
      const combinedFiles = [...repliedFiles, ...attachments];
      return {
        messages: [
          {
            senderName: formatMessageAuthor(replied),
            text: repliedText,
            attachmentNames: combinedFiles.map((file) => file.fileName),
            sentAt: toDateFromUnix(replied.date).toISOString(),
          },
        ],
        files: combinedFiles,
        ...(argsOrText.length > 0 ? { projectHint: argsOrText } : {}),
      };
    }

    const countMatch = LEADING_COUNT_PATTERN.exec(argsOrText);
    const rawCount = countMatch?.[1];
    if (countMatch && rawCount) {
      const parsedCount = Number.parseInt(rawCount, 10);
      if (parsedCount >= 1 && parsedCount <= MAX_BUFFER_FETCH_COUNT) {
        const buffered = await this.repo.getRecentBufferedMessages(
          BigInt(message.chat.id),
          parsedCount,
        );
        const projectHint = countMatch[2]?.trim();
        return {
          messages: buffered.map((item) => ({
            senderName: item.senderName,
            text: item.text,
            attachmentNames: item.attachments.map((file) => file.fileName),
            sentAt: item.sentAt.toISOString(),
          })),
          files: buffered.flatMap((item) => [...item.attachments]),
          ...(projectHint ? { projectHint } : {}),
        };
      }
    }

    if (argsOrText.length > 0 || attachments.length > 0) {
      return {
        messages: [
          {
            senderName: formatMessageAuthor(message),
            text: argsOrText,
            attachmentNames: attachments.map((file) => file.fileName),
            sentAt: toDateFromUnix(message.date).toISOString(),
          },
        ],
        files: [...attachments],
        ...(argsOrText.length > 0 ? { projectHint: argsOrText } : {}),
      };
    }

    const fallbackBuffered = await this.repo.getRecentBufferedMessages(BigInt(message.chat.id), 1);
    return {
      messages: fallbackBuffered.map((item) => ({
        senderName: item.senderName,
        text: item.text,
        attachmentNames: item.attachments.map((file) => file.fileName),
        sentAt: item.sentAt.toISOString(),
      })),
      files: fallbackBuffered.flatMap((item) => [...item.attachments]),
    };
  }

  /**
   * Обрабатывает нажатия inline-кнопок на карточке черновика (`tg:<action>:<draftId>[:<extra>]`).
   * Гарантирует ответ на `callback_query` даже при непредвиденной ошибке, чтобы кнопки не зависали.
   */
  private async handleCallbackQuery(callbackQuery: ITelegramCallbackQuery): Promise<void> {
    try {
      await this.processCallbackQuery(callbackQuery);
    } catch (error: unknown) {
      this.logger.error(
        `Ошибка обработки callback_query ${callbackQuery.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        LOG_CONTEXT,
        error instanceof Error ? error.stack : undefined,
      );
      try {
        await this.telegram.answerCallbackQuery(
          callbackQuery.id,
          'Не удалось выполнить действие',
        );
      } catch {
        // Игнорируем ошибку при повторном или просроченном ответе на callback_query.
      }
    }
  }

  /** Внутренний маршрутизатор `callback_query`. */
  private async processCallbackQuery(callbackQuery: ITelegramCallbackQuery): Promise<void> {
    const data = callbackQuery.data?.trim() ?? '';
    const parts = data.split(':');
    const [prefix, action, draftId, extra] = parts;

    if (prefix !== 'tg' || !action || !draftId) {
      await this.telegram.answerCallbackQuery(callbackQuery.id);
      return;
    }

    const caller = await this.repo.findUserByTelegramId(BigInt(callbackQuery.from.id));
    if (!caller) {
      await this.telegram.answerCallbackQuery(
        callbackQuery.id,
        'Сначала привяжите аккаунт через /start <код>',
      );
      return;
    }

    const draft = await this.repo.findDraftById(draftId);
    if (!draft) {
      await this.telegram.answerCallbackQuery(callbackQuery.id, 'Черновик не найден или истёк');
      return;
    }

    const role = await this.repo.findUserStudioRole(draft.studioId, caller.id);
    if (!role) {
      await this.telegram.answerCallbackQuery(callbackQuery.id, 'Нет доступа к этой студии');
      return;
    }

    const isGroupDraft =
      draft.chatId < 0n ||
      (callbackQuery.message !== undefined && callbackQuery.message.chat.type !== 'private');
    if (isGroupDraft) {
      const linkedChat = await this.repo.findChatByTelegramChatId(draft.chatId);
      if (!linkedChat || linkedChat.studioId !== draft.studioId) {
        await this.telegram.answerCallbackQuery(
          callbackQuery.id,
          'Этот чат больше не привязан к студии',
        );
        return;
      }
    }

    const chatId = callbackQuery.message ? BigInt(callbackQuery.message.chat.id) : draft.chatId;
    const messageId = callbackQuery.message?.message_id;

    if (action === 'noop') {
      await this.telegram.answerCallbackQuery(callbackQuery.id);
      return;
    }

    if (action === 'cancel') {
      await this.handleCancelCallback(callbackQuery.id, draft, caller, role, chatId, messageId);
      return;
    }

    if (action === 'pick') {
      await this.handlePickProjectCallback(
        callbackQuery.id,
        draft,
        caller,
        role,
        chatId,
        messageId,
      );
      return;
    }

    if (action === 'tpick') {
      await this.handlePickTaskCallback(
        callbackQuery.id,
        draft,
        caller,
        role,
        chatId,
        messageId,
        '0',
      );
      return;
    }

    if (action === 'tpage') {
      await this.handlePickTaskCallback(
        callbackQuery.id,
        draft,
        caller,
        role,
        chatId,
        messageId,
        extra,
      );
      return;
    }

    if (action === 'ts') {
      await this.handleSelectTaskCallback(
        callbackQuery.id,
        draft,
        extra,
        caller,
        role,
        chatId,
        messageId,
      );
      return;
    }

    if (action === 'ta' || action === 'tan') {
      await this.handleAppendToTaskCallback(
        callbackQuery.id,
        action,
        draft,
        extra,
        caller,
        role,
        chatId,
        messageId,
      );
      return;
    }

    if (action === 'back') {
      await this.handleBackCallback(callbackQuery.id, draft, caller, role, chatId, messageId);
      return;
    }

    if (action === 'p' || action === 'proj') {
      await this.handleSelectProjectCallback(
        callbackQuery.id,
        draft,
        extra,
        caller,
        role,
        chatId,
        messageId,
      );
      return;
    }

    if (action === 'save' || action === 'notify' || action === 'task' || action === 'tasknotify') {
      await this.handleCommitDraftCallback(
        callbackQuery.id,
        action,
        draft,
        caller,
        role,
        chatId,
        messageId,
      );
      return;
    }

    await this.telegram.answerCallbackQuery(callbackQuery.id);
  }

  /** Отменяет черновик (разрешено автору черновика или руководителю студии). */
  private async handleCancelCallback(
    callbackQueryId: string,
    draft: ITelegramPendingDraftRecord,
    caller: IUserTelegramProfile,
    role: StudioRole,
    chatId: bigint,
    messageId: number | undefined,
  ): Promise<void> {
    if (draft.createdByUserId !== caller.id && role !== StudioRole.HEAD) {
      await this.telegram.answerCallbackQuery(
        callbackQueryId,
        'Отменить черновик может только его автор или руководитель студии',
      );
      return;
    }

    await this.repo.deleteDraft(draft.id);
    if (messageId !== undefined) {
      await this.telegram.editMessageText({
        chatId,
        messageId,
        text: '❌ Черновик отменён.',
      });
    }
    await this.telegram.answerCallbackQuery(callbackQueryId, 'Черновик отменён');
  }

  /** Показывает inline-список доступных пользователю проектов студии для смены целевого проекта. */
  private async handlePickProjectCallback(
    callbackQueryId: string,
    draft: ITelegramPendingDraftRecord,
    caller: IUserTelegramProfile,
    role: StudioRole,
    chatId: bigint,
    messageId: number | undefined,
    notice?: string,
  ): Promise<void> {
    const projects = await this.repo.findAccessibleStudioProjects(draft.studioId, caller.id, role);
    if (projects.length === 0) {
      await this.telegram.answerCallbackQuery(
        callbackQueryId,
        role === StudioRole.HEAD
          ? 'В студии пока нет проектов'
          : 'У вас нет доступных проектов в этой студии',
      );
      return;
    }

    if (messageId !== undefined) {
      await this.telegram.editMessageText({
        chatId,
        messageId,
        text: `📁 Выберите проект для материала «${draft.title}»:`,
        replyMarkup: this.buildProjectPickerKeyboard(draft, projects),
      });
    }
    await this.telegram.answerCallbackQuery(callbackQueryId, notice);
  }

  /** Возвращает исходную карточку черновика из экрана выбора проекта. */
  private async handleBackCallback(
    callbackQueryId: string,
    draft: ITelegramPendingDraftRecord,
    caller: IUserTelegramProfile,
    role: StudioRole,
    chatId: bigint,
    messageId: number | undefined,
  ): Promise<void> {
    const projects = await this.repo.findAccessibleStudioProjects(draft.studioId, caller.id, role);
    const projectTitle =
      projects.find((project) => project.id === draft.suggestedProjectId)?.title ?? null;

    if (messageId !== undefined) {
      await this.telegram.editMessageText({
        chatId,
        messageId,
        text: this.formatDraftCard(draft, projectTitle, role),
        replyMarkup: this.buildDraftKeyboard(draft, projectTitle, role),
      });
    }
    await this.telegram.answerCallbackQuery(callbackQueryId);
  }

  /** Обновляет выбранный проект черновика (с проверкой RBAC) и возвращает клавиатуру действий. */
  private async handleSelectProjectCallback(
    callbackQueryId: string,
    draft: ITelegramPendingDraftRecord,
    projectId: string | undefined,
    caller: IUserTelegramProfile,
    role: StudioRole,
    chatId: bigint,
    messageId: number | undefined,
  ): Promise<void> {
    if (!projectId) {
      await this.telegram.answerCallbackQuery(callbackQueryId, 'Проект не указан');
      return;
    }

    const projects = await this.repo.findAccessibleStudioProjects(draft.studioId, caller.id, role);
    const selected =
      projects.find((project) => project.id === projectId) ??
      projects.find((project) => project.id.startsWith(projectId));
    if (!selected) {
      await this.telegram.answerCallbackQuery(callbackQueryId, 'Проект не найден или недоступен');
      return;
    }

    const updatedDraft = (await this.repo.updateDraftProject(draft.id, selected.id)) ?? {
      ...draft,
      suggestedProjectId: selected.id,
    };

    if (messageId !== undefined) {
      await this.telegram.editMessageText({
        chatId,
        messageId,
        text: this.formatDraftCard(updatedDraft, selected.title, role),
        replyMarkup: this.buildDraftKeyboard(updatedDraft, selected.title, role),
      });
    }
    await this.telegram.answerCallbackQuery(callbackQueryId, `Выбран проект «${selected.title}»`);
  }

  /**
   * Подтверждает черновик: проверяет права, атомарно забирает черновик (`claimDraftById`),
   * создаёт `InboxItem` (`source = TELEGRAM`), перекладывает файлы в облачное хранилище студии
   * (папка `Telegram`), а при `task` / `notify` конвертирует материал в задачу (`HEAD`)
   * или асинхронно уведомляет участников проекта.
   */
  private async handleCommitDraftCallback(
    callbackQueryId: string,
    action: 'save' | 'notify' | 'task' | 'tasknotify',
    draft: ITelegramPendingDraftRecord,
    caller: IUserTelegramProfile,
    role: StudioRole,
    chatId: bigint,
    messageId: number | undefined,
  ): Promise<void> {
    const createsTask = action === 'task' || action === 'tasknotify';
    const sendsNotification = action === 'notify' || action === 'tasknotify';

    if (createsTask && role !== StudioRole.HEAD) {
      await this.telegram.answerCallbackQuery(
        callbackQueryId,
        'Создавать задачи напрямую может только руководитель студии',
      );
      return;
    }

    if (!draft.suggestedProjectId) {
      await this.handlePickProjectCallback(
        callbackQueryId,
        draft,
        caller,
        role,
        chatId,
        messageId,
        'Сначала выберите проект',
      );
      return;
    }

    const project = await this.repo.findStudioProjectWithStudio(
      draft.studioId,
      draft.suggestedProjectId,
    );
    if (!project) {
      await this.handlePickProjectCallback(
        callbackQueryId,
        draft,
        caller,
        role,
        chatId,
        messageId,
        'Проект не найден, выберите другой',
      );
      return;
    }

    if (role !== StudioRole.HEAD) {
      const accessibleProjects = await this.repo.findAccessibleStudioProjects(
        draft.studioId,
        caller.id,
        role,
      );
      if (!accessibleProjects.some((item) => item.id === project.id)) {
        await this.telegram.answerCallbackQuery(
          callbackQueryId,
          'У вас нет доступа к выбранному проекту',
        );
        return;
      }
    }

    const claimed = await this.repo.claimDraftById(draft.id);
    if (!claimed) {
      await this.telegram.answerCallbackQuery(callbackQueryId, 'Черновик уже обработан');
      return;
    }

    let callbackAnswered = false;
    if (draft.files.length > 0) {
      await this.telegram.answerCallbackQuery(callbackQueryId, '⏳ Загружаем файлы…');
      callbackAnswered = true;
      if (messageId !== undefined) {
        await this.telegram.editMessageText({
          chatId,
          messageId,
          text: `⏳ Сохраняем материал и загружаем файлы (${draft.files.length})…`,
        });
      }
    }

    const inboxItem = await this.inboxRepo.create({
      studioId: draft.studioId,
      projectId: project.id,
      source: InboxSource.TELEGRAM,
      title: draft.title,
      summary: draft.summary,
      rawText: draft.rawText,
      sender: draft.sender,
      status: InboxStatus.NEW,
      createdById: caller.id,
    });

    const uploadStats = await this.transferDraftFilesToStorage(
      draft.files,
      project.studioId,
      project.studioName,
      project.id,
      project.title,
      { kind: 'inbox', inboxItemId: inboxItem.id },
      caller.id,
    );

    const attachedLinksCount = await this.attachDraftExternalLinks(
      project.id,
      { kind: 'inbox', inboxItemId: inboxItem.id },
      draft.rawText ?? '',
      caller.id,
    );

    if (createsTask) {
      const description =
        [draft.summary, draft.rawText].filter(Boolean).join('\n\n') || undefined;
      await this.inboxService.convertToTask(project.id, inboxItem.id, caller.id, {
        title: draft.title,
        description,
        type: draft.suggestedTaskType,
        ...(draft.suggestedDeadline
          ? { deadline: draft.suggestedDeadline.toISOString() }
          : {}),
      });
    }

    const origin = this.config.frontendOrigin.replace(/\/+$/, '');
    const targetUrl = createsTask
      ? `${origin}/projects/${project.id}/board`
      : `${origin}/projects/${project.id}/materials`;

    let notifiedCount = 0;
    if (sendsNotification) {
      notifiedCount = await this.notifyProjectMembers(
        project.id,
        project.title,
        draft,
        caller,
        targetUrl,
      );
    }

    const lines = [
      createsTask
        ? `✅ Задача создана в проекте «${project.title}»`
        : `✅ Сохранено в проект «${project.title}»`,
      `📌 ${draft.title}`,
    ];
    if (uploadStats.uploadedCount > 0) {
      lines.push(`📎 Загружено файлов: ${uploadStats.uploadedCount}`);
    }
    if (uploadStats.failedCount > 0) {
      lines.push(`⚠️ Не удалось загрузить файлов: ${uploadStats.failedCount}`);
    }
    if (attachedLinksCount > 0) {
      lines.push(`🔗 Прикреплено ссылок: ${attachedLinksCount}`);
    }
    if (sendsNotification) {
      lines.push(`🔔 Уведомлено участников: ${notifiedCount}`);
    }
    lines.push(`🔗 ${targetUrl}`);

    if (messageId !== undefined) {
      await this.telegram.editMessageText({
        chatId,
        messageId,
        text: lines.join('\n'),
      });
    }

    if (!callbackAnswered) {
      await this.telegram.answerCallbackQuery(
        callbackQueryId,
        createsTask ? 'Задача создана' : 'Сохранено в материалы',
      );
    }
  }

  /** Показывает постраничный inline-список задач выбранного проекта для дополнения. */
  private async handlePickTaskCallback(
    callbackQueryId: string,
    draft: ITelegramPendingDraftRecord,
    caller: IUserTelegramProfile,
    role: StudioRole,
    chatId: bigint,
    messageId: number | undefined,
    rawPage?: string,
  ): Promise<void> {
    const accessibleProjects = await this.repo.findAccessibleStudioProjects(
      draft.studioId,
      caller.id,
      role,
    );
    const project = draft.suggestedProjectId
      ? (accessibleProjects.find((item) => item.id === draft.suggestedProjectId) ?? null)
      : null;

    if (!project) {
      await this.handlePickProjectCallback(
        callbackQueryId,
        draft,
        caller,
        role,
        chatId,
        messageId,
        'Сначала выберите доступный проект',
      );
      return;
    }

    const tasks = await this.repo.findProjectTasksForPicker(project.id, MAX_PICKER_TASKS);
    if (tasks.length === 0) {
      await this.telegram.answerCallbackQuery(callbackQueryId, 'В этом проекте пока нет задач');
      return;
    }

    const totalPages = Math.max(1, Math.ceil(tasks.length / TASKS_PER_PICKER_PAGE));
    const parsedPage = rawPage !== undefined ? Number.parseInt(rawPage, 10) : 0;
    const page = Number.isFinite(parsedPage)
      ? Math.min(Math.max(parsedPage, 0), totalPages - 1)
      : 0;
    const pageTasks = tasks.slice(
      page * TASKS_PER_PICKER_PAGE,
      (page + 1) * TASKS_PER_PICKER_PAGE,
    );

    const pageSuffix = totalPages > 1 ? ` (стр. ${page + 1}/${totalPages})` : '';
    if (messageId !== undefined) {
      await this.telegram.editMessageText({
        chatId,
        messageId,
        text: `📎 Выберите задачу в проекте «${project.title}»${pageSuffix}:`,
        replyMarkup: this.buildTaskPickerKeyboard(draft, pageTasks, page, totalPages),
      });
    }
    await this.telegram.answerCallbackQuery(callbackQueryId);
  }

  /** Показывает карточку подтверждения перед дополнением выбранной существующей задачи. */
  private async handleSelectTaskCallback(
    callbackQueryId: string,
    draft: ITelegramPendingDraftRecord,
    taskIdOrPrefix: string | undefined,
    caller: IUserTelegramProfile,
    role: StudioRole,
    chatId: bigint,
    messageId: number | undefined,
  ): Promise<void> {
    if (!taskIdOrPrefix) {
      await this.telegram.answerCallbackQuery(callbackQueryId, 'Задача не указана');
      return;
    }

    const accessibleProjects = await this.repo.findAccessibleStudioProjects(
      draft.studioId,
      caller.id,
      role,
    );
    const project = draft.suggestedProjectId
      ? (accessibleProjects.find((item) => item.id === draft.suggestedProjectId) ?? null)
      : null;

    if (!project) {
      await this.handlePickProjectCallback(
        callbackQueryId,
        draft,
        caller,
        role,
        chatId,
        messageId,
        'Сначала выберите доступный проект',
      );
      return;
    }

    const task = await this.repo.findProjectTaskByIdOrPrefix(project.id, taskIdOrPrefix);
    if (!task) {
      await this.telegram.answerCallbackQuery(callbackQueryId, 'Задача не найдена');
      return;
    }

    if (messageId !== undefined) {
      await this.telegram.editMessageText({
        chatId,
        messageId,
        text: this.formatAppendTaskConfirmCard(draft, project.title, task),
        replyMarkup: this.buildAppendTaskConfirmKeyboard(draft, task),
      });
    }
    await this.telegram.answerCallbackQuery(callbackQueryId);
  }

  /**
   * Дополняет существующую задачу проекта из черновика Telegram:
   * проверяет доступ к проекту, атомарно забирает черновик, дописывает описание,
   * перекладывает файлы в `Задачи/Telegram`, прикрепляет внешние ссылки, публикует `task.updated`
   * и при `tan` асинхронно уведомляет участников проекта.
   */
  private async handleAppendToTaskCallback(
    callbackQueryId: string,
    action: 'ta' | 'tan',
    draft: ITelegramPendingDraftRecord,
    taskIdOrPrefix: string | undefined,
    caller: IUserTelegramProfile,
    role: StudioRole,
    chatId: bigint,
    messageId: number | undefined,
  ): Promise<void> {
    const sendsNotification = action === 'tan';

    if (!taskIdOrPrefix) {
      await this.telegram.answerCallbackQuery(callbackQueryId, 'Задача не указана');
      return;
    }

    if (!draft.suggestedProjectId) {
      await this.handlePickProjectCallback(
        callbackQueryId,
        draft,
        caller,
        role,
        chatId,
        messageId,
        'Сначала выберите проект',
      );
      return;
    }

    const project = await this.repo.findStudioProjectWithStudio(
      draft.studioId,
      draft.suggestedProjectId,
    );
    if (!project) {
      await this.handlePickProjectCallback(
        callbackQueryId,
        draft,
        caller,
        role,
        chatId,
        messageId,
        'Проект не найден, выберите другой',
      );
      return;
    }

    if (role !== StudioRole.HEAD) {
      const accessibleProjects = await this.repo.findAccessibleStudioProjects(
        draft.studioId,
        caller.id,
        role,
      );
      if (!accessibleProjects.some((item) => item.id === project.id)) {
        await this.telegram.answerCallbackQuery(
          callbackQueryId,
          'У вас нет доступа к выбранному проекту',
        );
        return;
      }
    }

    const task = await this.repo.findProjectTaskByIdOrPrefix(project.id, taskIdOrPrefix);
    if (!task) {
      await this.telegram.answerCallbackQuery(callbackQueryId, 'Задача не найдена');
      return;
    }

    const claimed = await this.repo.claimDraftById(draft.id);
    if (!claimed) {
      await this.telegram.answerCallbackQuery(callbackQueryId, 'Черновик уже обработан');
      return;
    }

    let callbackAnswered = false;
    if (draft.files.length > 0) {
      await this.telegram.answerCallbackQuery(callbackQueryId, '⏳ Загружаю файлы в задачу…');
      callbackAnswered = true;
      if (messageId !== undefined) {
        await this.telegram.editMessageText({
          chatId,
          messageId,
          text: `⏳ Добавляем материалы и загружаем файлы в задачу «${task.title}» (${draft.files.length})…`,
        });
      }
    }

    const noteBlock = buildTaskAppendNoteBlock(draft);
    let descriptionUpdated = false;
    if (noteBlock !== null) {
      const updatedTask = await this.repo.appendDescriptionToTask(project.id, task.id, noteBlock);
      descriptionUpdated = updatedTask !== null;
    }

    const target: DraftAttachmentTarget = { kind: 'task', taskId: task.id };
    const uploadStats = await this.transferDraftFilesToStorage(
      draft.files,
      project.studioId,
      project.studioName,
      project.id,
      project.title,
      target,
      caller.id,
    );

    const attachedLinksCount = await this.attachDraftExternalLinks(
      project.id,
      target,
      draft.rawText ?? '',
      caller.id,
    );

    if (this.boardEvents) {
      try {
        const taskDto = await this.repo.findProjectTaskDto(project.id, task.id);
        if (taskDto) {
          await this.boardEvents.notify({
            type: 'task.updated',
            projectId: project.id,
            actorId: caller.id,
            occurredAt: new Date().toISOString(),
            payload: taskDto,
          });
        }
      } catch (error: unknown) {
        this.logger.warn(
          `Не удалось опубликовать событие task.updated для задачи ${task.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
          LOG_CONTEXT,
        );
      }
    }

    const origin = this.config.frontendOrigin.replace(/\/+$/, '');
    const boardUrl = `${origin}/projects/${project.id}/board`;

    let notifiedCount = 0;
    if (sendsNotification) {
      notifiedCount = await this.notifyProjectMembersTaskAppend(
        project.id,
        project.title,
        task,
        draft,
        caller,
        uploadStats.uploadedCount,
        attachedLinksCount,
        boardUrl,
      );
    }

    const lines = [
      `✅ Добавлено в задачу «${task.title}»`,
      `📁 Проект: ${project.title}`,
    ];
    if (descriptionUpdated) {
      lines.push('📝 Описание дополнено');
    }
    if (uploadStats.uploadedCount > 0) {
      lines.push(`📎 Загружено файлов: ${uploadStats.uploadedCount}`);
    }
    if (uploadStats.failedCount > 0) {
      lines.push(`⚠️ Не удалось загрузить файлов: ${uploadStats.failedCount}`);
    }
    if (attachedLinksCount > 0) {
      lines.push(`🔗 Прикреплено ссылок: ${attachedLinksCount}`);
    }
    if (sendsNotification) {
      lines.push(`🔔 Уведомлено участников: ${notifiedCount}`);
    }
    lines.push(`🔗 ${boardUrl}`);

    if (messageId !== undefined) {
      await this.telegram.editMessageText({
        chatId,
        messageId,
        text: lines.join('\n'),
      });
    }

    if (!callbackAnswered) {
      await this.telegram.answerCallbackQuery(callbackQueryId, 'Добавлено в задачу');
    }
  }

  /** Прикрепляет внешние HTTP/HTTPS-ссылки из текста черновика к материалу или задаче. */
  private async attachDraftExternalLinks(
    projectId: string,
    target: DraftAttachmentTarget,
    rawText: string,
    uploadedById: string,
  ): Promise<number> {
    const extractedUrls = extractUrlsFromText(rawText);
    let attachedLinksCount = 0;
    for (const link of extractedUrls) {
      try {
        await this.attachmentsRepo.create({
          projectId,
          inboxItemId: target.kind === 'inbox' ? target.inboxItemId : null,
          taskId: target.kind === 'task' ? target.taskId : null,
          provider: StorageProvider.EXTERNAL_LINK,
          providerFileId: randomUUID(),
          name: link.name,
          mimeType: EXTERNAL_LINK_MIME_TYPE,
          sizeBytes: 0n,
          webViewLink: link.url,
          uploadedById,
        });
        attachedLinksCount += 1;
      } catch (error: unknown) {
        const targetLabel =
          target.kind === 'inbox' ? `материалу ${target.inboxItemId}` : `задаче ${target.taskId}`;
        this.logger.warn(
          `Не удалось прикрепить внешнюю ссылку ${link.url} к ${targetLabel}: ${
            error instanceof Error ? error.message : String(error)
          }`,
          LOG_CONTEXT,
        );
      }
    }
    return attachedLinksCount;
  }

  /**
   * Скачивает прикреплённые файлы из Telegram и загружает их в облачное хранилище проекта
   * (`Telegram` для материалов, `Задачи/Telegram` для существующей задачи) через `IStorageProvider`.
   * Ошибка на отдельном файле логируется и не срывает сохранение.
   */
  private async transferDraftFilesToStorage(
    files: readonly ITelegramStoredFileDescriptor[],
    studioId: string,
    studioName: string,
    projectId: string,
    projectTitle: string,
    target: DraftAttachmentTarget,
    uploadedById: string,
  ): Promise<{ uploadedCount: number; failedCount: number }> {
    if (files.length === 0) {
      return { uploadedCount: 0, failedCount: 0 };
    }

    let resolved: IResolvedStorageProvider;
    try {
      resolved = await this.storage.resolveProviderForStudio(studioId);
    } catch (error: unknown) {
      this.logger.error(
        `Не удалось определить хранилище студии ${studioId} для файлов Telegram: ${
          error instanceof Error ? error.message : String(error)
        }`,
        LOG_CONTEXT,
        error instanceof Error ? error.stack : undefined,
      );
      return { uploadedCount: 0, failedCount: files.length };
    }

    const { provider, credentials } = resolved;
    let folderId: string;
    try {
      const folder = await provider.ensureProjectFolder({
        studioId,
        studioName,
        projectId,
        projectTitle,
        subfolder: target.kind === 'task' ? TASKS_STORAGE_SUBFOLDER : TELEGRAM_SUBFOLDER,
        ...(target.kind === 'task' ? { subfolderSegments: [TELEGRAM_SUBFOLDER] } : {}),
        credentials,
      });
      folderId = folder.folderId;
    } catch (error: unknown) {
      this.logger.error(
        `Не удалось подготовить папку Telegram в хранилище проекта ${projectId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        LOG_CONTEXT,
        error instanceof Error ? error.stack : undefined,
      );
      return { uploadedCount: 0, failedCount: files.length };
    }

    let uploadedCount = 0;
    let failedCount = 0;

    for (const file of files) {
      const ok = await this.transferSingleFile(
        provider,
        credentials,
        folderId,
        projectId,
        target,
        uploadedById,
        file,
      );
      if (ok) {
        uploadedCount += 1;
      } else {
        failedCount += 1;
      }
    }

    return { uploadedCount, failedCount };
  }

  /** Перекладывает один файл Telegram в облачное хранилище и создаёт запись `Attachment`. */
  private async transferSingleFile(
    provider: IStorageProvider,
    credentials: IResolvedStorageProvider['credentials'],
    folderId: string,
    projectId: string,
    target: DraftAttachmentTarget,
    uploadedById: string,
    file: ITelegramStoredFileDescriptor,
  ): Promise<boolean> {
    const maxBytes = this.config.storageMaxUploadBytes;
    if (file.fileSize > maxBytes) {
      this.logger.warn(
        `Файл Telegram (${file.fileName}) превышает допустимый лимит загрузки (${file.fileSize} > ${maxBytes} Б)`,
        LOG_CONTEXT,
      );
      return false;
    }

    let buffer: Buffer | null = null;
    try {
      const downloaded = await this.telegram.downloadFile(file.fileId, { maxBytes });
      if (downloaded.sizeBytes > maxBytes) {
        this.logger.warn(
          `Скачанный файл Telegram (${file.fileName}) превышает допустимый лимит загрузки (${downloaded.sizeBytes} > ${maxBytes} Б)`,
          LOG_CONTEXT,
        );
        return false;
      }
      buffer = downloaded.buffer;

      const fileName = sanitizeFileName(file.fileName);
      const mimeType = sanitizeMimeType(file.mimeType);

      const uploaded = await provider.uploadFile({
        folderId,
        fileName,
        mimeType,
        buffer,
        credentials,
      });

      try {
        await this.attachmentsRepo.create({
          projectId,
          inboxItemId: target.kind === 'inbox' ? target.inboxItemId : null,
          taskId: target.kind === 'task' ? target.taskId : null,
          provider: uploaded.provider,
          providerFileId: uploaded.providerFileId,
          name: fileName,
          mimeType,
          sizeBytes: BigInt(uploaded.sizeBytes),
          webViewLink: uploaded.webViewLink,
          uploadedById,
        });
        return true;
      } catch (dbError: unknown) {
        try {
          await provider.deleteFile(uploaded.providerFileId, credentials);
        } catch (cleanupError: unknown) {
          this.logger.error(
            `Не удалось откатить файл ${uploaded.providerFileId} после ошибки БД: ${
              cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
            }`,
            LOG_CONTEXT,
            cleanupError instanceof Error ? cleanupError.stack : undefined,
          );
        }
        throw dbError;
      }
    } catch (error: unknown) {
      this.logger.error(
        `Ошибка перекладки файла Telegram (${file.fileName}): ${
          error instanceof Error ? error.message : String(error)
        }`,
        LOG_CONTEXT,
        error instanceof Error ? error.stack : undefined,
      );
      return false;
    } finally {
      buffer = null;
    }
  }

  /**
   * Запускает асинхронную рассылку кратких Telegram-уведомлений участникам проекта
   * с ограничением частоты на отправителя, не блокируя обработчик webhook/polling.
   */
  private async notifyProjectMembers(
    projectId: string,
    projectTitle: string,
    draft: ITelegramPendingDraftRecord,
    caller: IUserTelegramProfile,
    materialsUrl: string,
  ): Promise<number> {
    const showSummary = !isRedundantSummary(draft.summary, draft.title, draft.sender);
    const textLines = [
      `🔔 Новый материал в проекте «${projectTitle}»`,
      '',
      `📌 ${draft.title}`,
      ...(showSummary && draft.summary ? [`📝 ${draft.summary.trim()}`] : []),
      `👤 Добавил: ${caller.name}`,
      `🔗 ${materialsUrl}`,
    ];
    return this.notifyProjectMembersWithText(projectId, caller, textLines.join('\n'));
  }

  /** Асинхронно уведомляет участников проекта о дополнении существующей задачи из Telegram. */
  private async notifyProjectMembersTaskAppend(
    projectId: string,
    projectTitle: string,
    task: IProjectTaskSummary,
    draft: ITelegramPendingDraftRecord,
    caller: IUserTelegramProfile,
    uploadedFilesCount: number,
    attachedLinksCount: number,
    boardUrl: string,
  ): Promise<number> {
    const textLines = [
      `📎 Дополнение к задаче «${task.title}»`,
      '',
      `📁 Проект: ${projectTitle}`,
      ...(draft.sender?.trim() ? [`💬 От: ${draft.sender.trim()}`] : []),
      `👤 Добавил: ${caller.name}`,
      ...(uploadedFilesCount > 0 ? [`📎 Файлов: ${uploadedFilesCount}`] : []),
      ...(attachedLinksCount > 0 ? [`🔗 Ссылок: ${attachedLinksCount}`] : []),
      `🔗 ${boardUrl}`,
    ];
    return this.notifyProjectMembersWithText(projectId, caller, textLines.join('\n'));
  }

  /** Общий лимитированный помощник асинхронной рассылки уведомлений участникам проекта. */
  private async notifyProjectMembersWithText(
    projectId: string,
    caller: IUserTelegramProfile,
    notificationText: string,
  ): Promise<number> {
    if (!this.notifyActorLimiter.tryConsume(caller.id)) {
      this.logger.warn(
        `Превышен лимит рассылки Telegram-уведомлений для пользователя ${caller.id}`,
        LOG_CONTEXT,
      );
      return 0;
    }

    const members = await this.repo.findProjectMembersWithTelegram(projectId);
    const recipients = members.filter(
      (member) =>
        member.userId !== caller.id &&
        member.telegramUserId !== null &&
        member.notificationsEnabled,
    );
    if (recipients.length === 0) {
      return 0;
    }

    void this.deliverNotificationsAsync(recipients, notificationText);

    return recipients.length;
  }

  /** Выполняет фоновую отправку Telegram-уведомлений с безопасной изоляцией ошибок. */
  private async deliverNotificationsAsync(
    recipients: readonly IProjectMemberTelegramInfo[],
    notificationText: string,
  ): Promise<void> {
    try {
      for (const recipient of recipients) {
        if (this.disposed) return;
        if (recipient.telegramUserId === null) continue;
        try {
          await this.telegram.sendMessage({
            chatId: recipient.telegramUserId,
            text: notificationText,
          });
        } catch (error: unknown) {
          this.logger.warn(
            `Не удалось отправить Telegram-уведомление пользователю ${recipient.userId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
            LOG_CONTEXT,
          );
        }
      }
    } catch (error: unknown) {
      this.logger.error(
        `Непредвиденный сбой фоновой рассылки Telegram-уведомлений: ${
          error instanceof Error ? error.message : String(error)
        }`,
        LOG_CONTEXT,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  /** Форматирует карточку черновика для отправки в Telegram. */
  private formatDraftCard(
    draft: ITelegramPendingDraftRecord,
    projectTitle: string | null,
    role: StudioRole = StudioRole.HEAD,
  ): string {
    const showSummary = !isRedundantSummary(draft.summary, draft.title, draft.sender);
    const extractedUrls = extractUrlsFromText(draft.rawText ?? '');

    const lines = [
      role === StudioRole.HEAD ? '📋 Новая задача' : '📥 Новый материал',
      '',
      `📌 ${draft.title}`,
      ...(showSummary && draft.summary ? [`📝 ${draft.summary.trim()}`] : []),
      `📁 Проект: ${projectTitle ?? 'не выбран'}`,
      `🏷 Тип: ${TASK_TYPE_LABELS[draft.suggestedTaskType]}`,
    ];

    if (draft.suggestedDeadline) {
      lines.push(`📅 Дедлайн: ${formatDeadlineDate(draft.suggestedDeadline)}`);
    }
    if (draft.files.length > 0) {
      lines.push(`📎 Файлов: ${draft.files.length}`);
    }
    if (extractedUrls.length > 0) {
      lines.push(`🔗 Ссылок: ${extractedUrls.length}`);
    }

    return lines.join('\n');
  }

  /** Строит inline-клавиатуру действий для карточки черновика (для руководителя по умолчанию — в задачи). */
  private buildDraftKeyboard(
    draft: ITelegramPendingDraftRecord,
    projectTitle: string | null,
    role: StudioRole,
  ): ITelegramInlineKeyboardMarkup {
    const rows: ITelegramInlineButton[][] = [];
    const isHead = role === StudioRole.HEAD;

    if (draft.suggestedProjectId && projectTitle) {
      rows.push([
        {
          text: isHead
            ? `✅ В задачи «${truncateLabel(projectTitle, 20)}»`
            : `✅ В материалы «${truncateLabel(projectTitle, 18)}»`,
          callback_data: isHead ? `tg:task:${draft.id}` : `tg:save:${draft.id}`,
        },
        {
          text: '📁 Другой проект',
          callback_data: `tg:pick:${draft.id}`,
        },
      ]);
      rows.push([
        {
          text: '📎 В существующую задачу',
          callback_data: `tg:tpick:${draft.id}`,
        },
      ]);
    } else {
      rows.push([
        {
          text: '📁 Выбрать проект',
          callback_data: `tg:pick:${draft.id}`,
        },
      ]);
    }

    if (isHead) {
      rows.push([
        {
          text: '📥 Только в материалы',
          callback_data: `tg:save:${draft.id}`,
        },
        {
          text: '🔔 В задачи и уведомить',
          callback_data: `tg:tasknotify:${draft.id}`,
        },
      ]);
    } else {
      rows.push([
        {
          text: '🔔 Сохранить и уведомить',
          callback_data: `tg:notify:${draft.id}`,
        },
      ]);
    }

    rows.push([
      {
        text: '❌ Отмена',
        callback_data: `tg:cancel:${draft.id}`,
      },
    ]);

    return { inline_keyboard: rows };
  }

  /** Строит inline-клавиатуру выбора проекта студии. */
  private buildProjectPickerKeyboard(
    draft: ITelegramPendingDraftRecord,
    projects: readonly IStudioProjectSummary[],
  ): ITelegramInlineKeyboardMarkup {
    const rows: ITelegramInlineButton[][] = projects
      .slice(0, MAX_PICKER_PROJECTS)
      .map((project) => [
        {
          text: `${project.id === draft.suggestedProjectId ? '✓ ' : '📁 '}${truncateLabel(project.title, 36)}`,
          callback_data: `tg:p:${draft.id}:${project.id.slice(0, 8)}`,
        },
      ]);

    rows.push([
      {
        text: '← Назад',
        callback_data: `tg:back:${draft.id}`,
      },
    ]);

    return { inline_keyboard: rows };
  }

  /** Строит постраничную inline-клавиатуру выбора существующей задачи проекта. */
  private buildTaskPickerKeyboard(
    draft: ITelegramPendingDraftRecord,
    tasks: readonly IProjectTaskSummary[],
    page: number,
    totalPages: number,
  ): ITelegramInlineKeyboardMarkup {
    const rows: ITelegramInlineButton[][] = tasks.map((task) => [
      {
        text: `${STAGE_ICONS[task.stage]} ${truncateLabel(task.title, 38)}`,
        callback_data: `tg:ts:${draft.id}:${task.id.slice(0, 8)}`,
      },
    ]);

    if (totalPages > 1) {
      const navRow: ITelegramInlineButton[] = [];
      if (page > 0) {
        navRow.push({
          text: '← Пред.',
          callback_data: `tg:tpage:${draft.id}:${page - 1}`,
        });
      }
      navRow.push({
        text: `Стр. ${page + 1}/${totalPages}`,
        callback_data: `tg:noop:${draft.id}`,
      });
      if (page < totalPages - 1) {
        navRow.push({
          text: 'След. →',
          callback_data: `tg:tpage:${draft.id}:${page + 1}`,
        });
      }
      rows.push(navRow);
    }

    rows.push([
      {
        text: '📁 Другой проект',
        callback_data: `tg:pick:${draft.id}`,
      },
      {
        text: '← Назад',
        callback_data: `tg:back:${draft.id}`,
      },
    ]);

    return { inline_keyboard: rows };
  }

  /** Форматирует экран подтверждения перед дополнением выбранной задачи. */
  private formatAppendTaskConfirmCard(
    draft: ITelegramPendingDraftRecord,
    projectTitle: string,
    task: IProjectTaskSummary,
  ): string {
    const previewBody = extractDraftAppendBody(draft);
    const extractedUrls = extractUrlsFromText(draft.rawText ?? '');

    const lines = [
      '📎 Добавить в задачу',
      '',
      `📌 ${task.title}`,
      `🏷 Этап: ${STAGE_ICONS[task.stage]} ${STAGE_LABELS[task.stage]}`,
      `📁 Проект: ${projectTitle}`,
    ];

    if (previewBody) {
      lines.push(`📝 ${truncateLabel(previewBody.replace(/\s+/g, ' ').trim(), 240)}`);
    }
    if (draft.files.length > 0) {
      lines.push(`📎 Файлов: ${draft.files.length}`);
    }
    if (extractedUrls.length > 0) {
      lines.push(`🔗 Ссылок: ${extractedUrls.length}`);
    }

    return lines.join('\n');
  }

  /** Строит inline-клавиатуру подтверждения добавления материалов в существующую задачу. */
  private buildAppendTaskConfirmKeyboard(
    draft: ITelegramPendingDraftRecord,
    task: IProjectTaskSummary,
  ): ITelegramInlineKeyboardMarkup {
    const taskShort8 = task.id.slice(0, 8);
    return {
      inline_keyboard: [
        [
          {
            text: '✅ Добавить в задачу',
            callback_data: `tg:ta:${draft.id}:${taskShort8}`,
          },
          {
            text: '🔔 Добавить и уведомить',
            callback_data: `tg:tan:${draft.id}:${taskShort8}`,
          },
        ],
        [
          {
            text: '← К списку задач',
            callback_data: `tg:tpick:${draft.id}`,
          },
          {
            text: '❌ Отмена',
            callback_data: `tg:cancel:${draft.id}`,
          },
        ],
      ],
    };
  }

  /** Определяет и кэширует username бота из конфигурации или `getMe`. */
  private async resolveBotUsername(botConfigured: boolean): Promise<string | null> {
    if (this.config.telegram?.botUsername) {
      return this.config.telegram.botUsername;
    }
    if (this.cachedBotUsername) {
      return this.cachedBotUsername;
    }
    if (!botConfigured) {
      return null;
    }

    try {
      const fetched = await this.telegram.getBotUsername();
      const normalized = fetched?.trim().replace(/^@/, '') ?? '';
      if (normalized.length > 0) {
        this.cachedBotUsername = normalized;
        return normalized;
      }
    } catch (error: unknown) {
      this.logger.warn(
        `Не удалось получить username Telegram-бота: ${
          error instanceof Error ? error.message : String(error)
        }`,
        LOG_CONTEXT,
      );
    }

    return null;
  }

  /** Запускает фоновый цикл long polling (`getUpdates`) для локальной разработки. */
  private startPolling(): void {
    if (this.pollingAbortController) return;
    const controller = new AbortController();
    this.pollingAbortController = controller;
    this.pollingTask = this.runPollingLoop(controller.signal);
    this.logger.log('Запущен long-polling цикл Telegram-бота', LOG_CONTEXT);
  }

  private async runPollingLoop(signal: AbortSignal): Promise<void> {
    let offset: number | undefined;

    while (!signal.aborted) {
      try {
        const updates = await this.telegram.getUpdates(offset, POLLING_TIMEOUT_SECONDS, signal);
        for (const update of updates) {
          offset = update.update_id + 1;
          try {
            await this.handleUpdate(update);
          } catch (updateError: unknown) {
            this.logger.error(
              `Ошибка обработки апдейта Telegram #${update.update_id}: ${
                updateError instanceof Error ? updateError.message : String(updateError)
              }`,
              LOG_CONTEXT,
              updateError instanceof Error ? updateError.stack : undefined,
            );
          }
        }
      } catch (pollError: unknown) {
        if (signal.aborted) break;
        this.logger.warn(
          `Сбой long polling Telegram: ${
            pollError instanceof Error ? pollError.message : String(pollError)
          }`,
          LOG_CONTEXT,
        );
        await abortableDelay(POLLING_ERROR_BACKOFF_MS, signal);
      }
    }
  }

  /** Запускает long polling при старте модуля, если включён `TELEGRAM_POLLING_ENABLED=true`. */
  public onModuleInit(): void {
    if (this.config.telegram?.pollingEnabled && this.telegram.isConfigured()) {
      this.startPolling();
    }
  }

  /** Детерминированно останавливает long polling при завершении приложения (принцип IV). */
  public onModuleDestroy(): void {
    this.dispose();
  }

  /** Немедленно прерывает фоновый long-polling цикл и очищает таймеры и лимитеры. */
  public dispose(): void {
    this.disposed = true;

    for (const batch of this.privateBatches.values()) {
      if (batch.timer !== null) {
        clearTimeout(batch.timer);
        batch.timer = null;
      }
    }
    this.privateBatches.clear();
    this.aiUserLimiter.clear();
    this.aiStudioLimiter.clear();
    this.notifyActorLimiter.clear();

    if (this.pollingAbortController) {
      this.pollingAbortController.abort();
      this.pollingAbortController = null;
    }
    this.pollingTask = null;
  }
}
