import { TelegramLinkKind } from '@prisma/client';

import {
  BoardEvent,
  ConvertInboxItemResultDto,
  ConvertInboxItemToTaskDto,
  InboxSource,
  InboxStatus,
  Priority,
  Stage,
  StorageProvider,
  StudioRole,
  TaskDto,
  TaskType,
} from '@hlopushka/shared';

import {
  AccessDeniedException,
  ConflictException,
  ErrorCodes,
  NotFoundException,
} from '@/core/exceptions';
import { BoardEventBus, IObserver } from '@/core/patterns/observer';
import type { IStorageFolderMeta } from '@/core/patterns/proxy';
import type {
  IAiMessageAnalysisInput,
  IAiMessageAnalysisResult,
  IAiMessageAnalyzer,
} from '@/core/patterns/strategy/ai-message-analyzer.interface';

import type { AppConfig } from '@/config/app.config';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type {
  IEnsureProjectFolderInput,
  IStorageCredentials,
  IStorageProvider,
  IUploadedFileResult,
  IUploadFileInput,
} from '@/infrastructure/storage';
import type {
  IDownloadedTelegramFile,
  IEditTelegramMessageInput,
  ISendTelegramMessageInput,
  ITelegramClient,
  ITelegramDownloadFileOptions,
  ITelegramUpdate,
} from '@/infrastructure/telegram/telegram-client.interface';

import type { AiService } from '@/modules/ai/ai.service';
import type {
  AttachmentRecord,
  AttachmentsRepository,
  CreateAttachmentData,
} from '@/modules/attachments/attachments.repository';
import {
  CreateInboxItemData,
  InboxItemRecord,
  InboxRepository,
} from '@/modules/inbox/inbox.repository';
import type { InboxService } from '@/modules/inbox/inbox.service';
import type { IResolvedStorageProvider, StorageService } from '@/modules/storage/storage.service';

import {
  IAppendBufferedMessageInput,
  ICreateTelegramDraftInput,
  ICreateTelegramLinkCodeInput,
  IProjectMemberTelegramInfo,
  IProjectTaskSummary,
  IStudioProjectSummary,
  IStudioProjectWithStudio,
  ITelegramBufferedMessageRecord,
  ITelegramChatLinkRecord,
  ITelegramLinkCodeRecord,
  ITelegramPendingDraftRecord,
  IUpsertStudioChatLinkInput,
  IUserStudioSummary,
  IUserTelegramProfile,
  TelegramRepository,
} from './telegram.repository';
import { extractUrlsFromText, TelegramService } from './telegram.service';

const STUDIO_ID = '11111111-1111-4111-8111-111111111111';
const STUDIO_NAME = 'Киностудия Рассвет';
const PROJECT_1 = '22222222-2222-4222-8222-222222222222';
const PROJECT_2 = '33333333-3333-4333-8333-333333333333';
const HEAD_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MEMBER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MEMBER_MUTED_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MEMBER_UNLINKED_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const GROUP_CHAT_ID = -1001234567890;
const HEAD_TG_ID = 1001;
const MEMBER_TG_ID = 1002;
const MEMBER_MUTED_TG_ID = 1003;
const NOW = new Date('2026-12-15T18:00:00.000Z');
const WEBHOOK_SECRET = 'super-secret-telegram-webhook-token-32chars';

class FakeTelegramRepository {
  public readonly users = new Map<string, IUserTelegramProfile>();
  public readonly linkCodes = new Map<string, ITelegramLinkCodeRecord>();
  public readonly chats = new Map<string, ITelegramChatLinkRecord>();
  public readonly studioRoles = new Map<string, StudioRole>();
  public readonly projects = new Map<string, IStudioProjectWithStudio>();
  public readonly projectMembers = new Map<string, IProjectMemberTelegramInfo[]>();
  public readonly tasks = new Map<string, IProjectTaskSummary & { version: number }>();
  public readonly buffer: ITelegramBufferedMessageRecord[] = [];
  public readonly drafts = new Map<string, ITelegramPendingDraftRecord>();
  private seq = 0;

  constructor() {
    this.users.set(HEAD_ID, {
      id: HEAD_ID,
      name: 'Аня Руководитель',
      telegramUserId: BigInt(HEAD_TG_ID),
      telegramUsername: 'anya_head',
      telegramNotificationsEnabled: true,
    });
    this.users.set(MEMBER_ID, {
      id: MEMBER_ID,
      name: 'Боря Монтажёр',
      telegramUserId: BigInt(MEMBER_TG_ID),
      telegramUsername: 'borya_edit',
      telegramNotificationsEnabled: true,
    });
    this.users.set(MEMBER_MUTED_ID, {
      id: MEMBER_MUTED_ID,
      name: 'Вера Колорист',
      telegramUserId: BigInt(MEMBER_MUTED_TG_ID),
      telegramUsername: 'vera_color',
      telegramNotificationsEnabled: false,
    });
    this.users.set(MEMBER_UNLINKED_ID, {
      id: MEMBER_UNLINKED_ID,
      name: 'Гриша Звук',
      telegramUserId: null,
      telegramUsername: null,
      telegramNotificationsEnabled: true,
    });

    this.studioRoles.set(`${STUDIO_ID}:${HEAD_ID}`, StudioRole.HEAD);
    this.studioRoles.set(`${STUDIO_ID}:${MEMBER_ID}`, StudioRole.MEMBER);
    this.studioRoles.set(`${STUDIO_ID}:${MEMBER_MUTED_ID}`, StudioRole.MEMBER);
    this.studioRoles.set(`${STUDIO_ID}:${MEMBER_UNLINKED_ID}`, StudioRole.MEMBER);

    this.projects.set(PROJECT_1, {
      id: PROJECT_1,
      title: 'Артленд тизер',
      studioId: STUDIO_ID,
      studioName: STUDIO_NAME,
    });
    this.projects.set(PROJECT_2, {
      id: PROJECT_2,
      title: 'Реклама кофе',
      studioId: STUDIO_ID,
      studioName: STUDIO_NAME,
    });

    this.projectMembers.set(PROJECT_1, [
      {
        userId: HEAD_ID,
        name: 'Аня Руководитель',
        telegramUserId: BigInt(HEAD_TG_ID),
        notificationsEnabled: true,
      },
      {
        userId: MEMBER_ID,
        name: 'Боря Монтажёр',
        telegramUserId: BigInt(MEMBER_TG_ID),
        notificationsEnabled: true,
      },
      {
        userId: MEMBER_MUTED_ID,
        name: 'Вера Колорист',
        telegramUserId: BigInt(MEMBER_MUTED_TG_ID),
        notificationsEnabled: false,
      },
      {
        userId: MEMBER_UNLINKED_ID,
        name: 'Гриша Звук',
        telegramUserId: null,
        notificationsEnabled: true,
      },
    ]);
  }

  public async findUserTelegram(userId: string): Promise<IUserTelegramProfile | null> {
    return this.users.get(userId) ?? null;
  }

  public async findUserByTelegramId(telegramUserId: bigint): Promise<IUserTelegramProfile | null> {
    for (const user of this.users.values()) {
      if (user.telegramUserId === telegramUserId) return user;
    }
    return null;
  }

  public async linkUserTelegram(
    userId: string,
    telegramUserId: bigint,
    username: string | null,
  ): Promise<IUserTelegramProfile> {
    for (const [id, user] of this.users.entries()) {
      if (user.telegramUserId === telegramUserId && id !== userId) {
        throw new ConflictException(
          'Этот Telegram-аккаунт уже привязан к другому профилю Хлопушки. Сначала отвяжите его в настройках старого аккаунта.',
          telegramUserId.toString(),
          ErrorCodes.MEMBER_ALREADY_EXISTS,
        );
      }
    }
    const current = this.users.get(userId);
    if (!current) {
      throw new NotFoundException('Пользователь не найден', userId, ErrorCodes.USER_NOT_FOUND);
    }
    const updated: IUserTelegramProfile = {
      ...current,
      telegramUserId,
      telegramUsername: username,
    };
    this.users.set(userId, updated);
    return updated;
  }

  public async unlinkUserTelegram(userId: string): Promise<void> {
    const current = this.users.get(userId);
    if (!current) {
      throw new NotFoundException('Пользователь не найден', userId, ErrorCodes.USER_NOT_FOUND);
    }
    this.users.set(userId, { ...current, telegramUserId: null, telegramUsername: null });
    for (const [code, record] of this.linkCodes.entries()) {
      if (
        record.userId === userId &&
        record.kind === TelegramLinkKind.USER &&
        record.consumedAt === null
      ) {
        this.linkCodes.set(code, { ...record, consumedAt: new Date() });
      }
    }
  }

  public async setUserNotifications(
    userId: string,
    enabled: boolean,
  ): Promise<IUserTelegramProfile> {
    const current = this.users.get(userId);
    if (!current) {
      throw new NotFoundException('Пользователь не найден', userId, ErrorCodes.USER_NOT_FOUND);
    }
    const updated: IUserTelegramProfile = { ...current, telegramNotificationsEnabled: enabled };
    this.users.set(userId, updated);
    return updated;
  }

  public async createLinkCode(
    input: ICreateTelegramLinkCodeInput,
  ): Promise<ITelegramLinkCodeRecord> {
    const now = new Date();
    const studioId = input.studioId ?? null;
    for (const [code, existing] of this.linkCodes.entries()) {
      if (existing.expiresAt <= now) {
        this.linkCodes.delete(code);
        continue;
      }
      if (
        existing.userId === input.userId &&
        existing.kind === input.kind &&
        existing.studioId === studioId &&
        existing.consumedAt === null
      ) {
        this.linkCodes.set(code, { ...existing, consumedAt: now });
      }
    }
    this.seq += 1;
    const code = `CODE${String(this.seq).padStart(8, '0')}`;
    const record: ITelegramLinkCodeRecord = {
      id: `code-id-${this.seq}`,
      code,
      kind: input.kind,
      userId: input.userId,
      studioId,
      expiresAt: input.expiresAt,
      consumedAt: null,
      createdAt: NOW,
    };
    this.linkCodes.set(code, record);
    return record;
  }

  public async findValidLinkCode(
    code: string,
    kind: TelegramLinkKind,
  ): Promise<ITelegramLinkCodeRecord | null> {
    const row = this.linkCodes.get(code.trim().toUpperCase());
    if (!row || row.kind !== kind || row.consumedAt !== null || row.expiresAt <= new Date()) {
      return null;
    }
    return row;
  }

  public async consumeValidLinkCode(
    code: string,
    kind: TelegramLinkKind,
  ): Promise<ITelegramLinkCodeRecord | null> {
    const valid = await this.findValidLinkCode(code, kind);
    if (!valid) return null;
    const consumed: ITelegramLinkCodeRecord = { ...valid, consumedAt: new Date() };
    this.linkCodes.set(valid.code, consumed);
    return consumed;
  }

  public async findStudioChats(studioId: string): Promise<ITelegramChatLinkRecord[]> {
    return [...this.chats.values()].filter((chat) => chat.studioId === studioId);
  }

  public async findChatByTelegramChatId(chatId: bigint): Promise<ITelegramChatLinkRecord | null> {
    for (const chat of this.chats.values()) {
      if (chat.chatId === chatId) return chat;
    }
    return null;
  }

  public async upsertStudioChatLink(
    input: IUpsertStudioChatLinkInput,
  ): Promise<ITelegramChatLinkRecord> {
    const existing = await this.findChatByTelegramChatId(input.chatId);
    if (existing && existing.studioId !== input.studioId) {
      throw new ConflictException(
        'Этот чат уже привязан к другой студии. Сначала отвяжите его в настройках прежней студии.',
        input.chatId.toString(),
        ErrorCodes.STUDIO_ACCESS_DENIED,
      );
    }
    const linker = this.users.get(input.linkedById);
    const id = existing?.id ?? `chat-link-${++this.seq}`;
    const record: ITelegramChatLinkRecord = {
      id,
      studioId: input.studioId,
      studioName: STUDIO_NAME,
      chatId: input.chatId,
      title: input.title,
      linkedBy: { id: input.linkedById, name: linker?.name ?? 'Руководитель' },
      createdAt: existing?.createdAt ?? NOW,
    };
    this.chats.set(id, record);
    return record;
  }

  public async deleteStudioChatLink(studioId: string, chatLinkId: string): Promise<void> {
    const existing = this.chats.get(chatLinkId);
    if (!existing || existing.studioId !== studioId) {
      throw new NotFoundException(
        'Привязанный чат Telegram не найден',
        chatLinkId,
        ErrorCodes.TELEGRAM_CHAT_NOT_FOUND,
      );
    }
    this.chats.delete(chatLinkId);
    for (let i = this.buffer.length - 1; i >= 0; i -= 1) {
      if (this.buffer[i]?.chatId === existing.chatId) {
        this.buffer.splice(i, 1);
      }
    }
    for (const [draftId, draft] of this.drafts.entries()) {
      if (draft.studioId === studioId && draft.chatId === existing.chatId) {
        this.drafts.delete(draftId);
      }
    }
  }

  public async findUserStudioRole(studioId: string, userId: string): Promise<StudioRole | null> {
    return this.studioRoles.get(`${studioId}:${userId}`) ?? null;
  }

  public async findUserStudios(userId: string): Promise<IUserStudioSummary[]> {
    const role = this.studioRoles.get(`${STUDIO_ID}:${userId}`);
    return role ? [{ id: STUDIO_ID, name: STUDIO_NAME, role }] : [];
  }

  public async findStudioProjects(studioId: string): Promise<IStudioProjectSummary[]> {
    return [...this.projects.values()]
      .filter((project) => project.studioId === studioId)
      .map(({ id, title }) => ({ id, title }));
  }

  public async findAccessibleStudioProjects(
    studioId: string,
    userId: string,
    role: StudioRole,
  ): Promise<IStudioProjectSummary[]> {
    return [...this.projects.values()]
      .filter((project) => {
        if (project.studioId !== studioId) return false;
        if (role === StudioRole.HEAD) return true;
        const members = this.projectMembers.get(project.id) ?? [];
        return members.some((member) => member.userId === userId);
      })
      .map(({ id, title }) => ({ id, title }));
  }

  public async findStudioProjectWithStudio(
    studioId: string,
    projectId: string,
  ): Promise<IStudioProjectWithStudio | null> {
    const found = this.projects.get(projectId);
    return found && found.studioId === studioId ? found : null;
  }

  public async findProjectMembersWithTelegram(
    projectId: string,
  ): Promise<IProjectMemberTelegramInfo[]> {
    return this.projectMembers.get(projectId) ?? [];
  }

  public async findProjectTasksForPicker(
    projectId: string,
    limit = 40,
  ): Promise<IProjectTaskSummary[]> {
    return [...this.tasks.values()]
      .filter((task) => task.projectId === projectId)
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .slice(0, limit)
      .sort((a, b) => {
        const aDone = a.stage === Stage.DONE ? 1 : 0;
        const bDone = b.stage === Stage.DONE ? 1 : 0;
        if (aDone !== bDone) return aDone - bDone;
        return b.updatedAt.getTime() - a.updatedAt.getTime();
      });
  }

  public async findProjectTaskByIdOrPrefix(
    projectId: string,
    idOrPrefix: string,
  ): Promise<IProjectTaskSummary | null> {
    const normalized = idOrPrefix.trim().toLowerCase();
    if (normalized.length === 0) return null;
    const projectTasks = [...this.tasks.values()].filter((task) => task.projectId === projectId);
    return (
      projectTasks.find((task) => task.id.toLowerCase() === normalized) ??
      projectTasks.find((task) => task.id.toLowerCase().startsWith(normalized)) ??
      null
    );
  }

  public async appendDescriptionToTask(
    projectId: string,
    taskId: string,
    appendedBlock: string,
    maxLength = 10_000,
  ): Promise<IProjectTaskSummary | null> {
    const current = this.tasks.get(taskId);
    if (!current || current.projectId !== projectId) return null;
    const existing = current.description?.trim() ?? '';
    const block = appendedBlock.trim();
    const combined =
      existing.length > 0 ? (block.length > 0 ? `${existing}\n\n${block}` : existing) : block;
    const nextDescription = combined.length > maxLength ? combined.slice(0, maxLength) : combined;
    const updated = {
      ...current,
      description: nextDescription,
      version: current.version + 1,
      updatedAt: new Date(),
    };
    this.tasks.set(taskId, updated);
    return updated;
  }

  public async findProjectTaskDto(projectId: string, taskId: string): Promise<TaskDto | null> {
    const task = this.tasks.get(taskId);
    if (!task || task.projectId !== projectId) return null;
    return {
      id: task.id,
      title: task.title,
      description: task.description,
      type: TaskType.EDITING,
      stage: task.stage,
      priority: Priority.MEDIUM,
      rank: 'a0',
      assignee: null,
      authorId: HEAD_ID,
      deadline: null,
      isOverdue: false,
      version: task.version,
      createdAt: NOW.toISOString(),
      updatedAt: task.updatedAt.toISOString(),
    };
  }

  public async appendBufferedMessage(input: IAppendBufferedMessageInput): Promise<void> {
    const idx = this.buffer.findIndex(
      (row) => row.chatId === input.chatId && row.messageId === input.messageId,
    );
    const record: ITelegramBufferedMessageRecord = {
      id: `buf-${++this.seq}`,
      chatId: input.chatId,
      messageId: input.messageId,
      senderName: input.senderName,
      senderTelegramId: input.senderTelegramId,
      text: input.text,
      attachments: [...input.attachments],
      sentAt: input.sentAt,
      expiresAt: input.expiresAt,
    };
    if (idx >= 0) {
      this.buffer[idx] = record;
    } else {
      this.buffer.push(record);
    }
  }

  public async getRecentBufferedMessages(
    chatId: bigint,
    limit: number,
  ): Promise<ITelegramBufferedMessageRecord[]> {
    const now = new Date();
    const matching = this.buffer
      .filter((row) => row.chatId === chatId && row.expiresAt > now)
      .sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime() || a.messageId - b.messageId);
    return matching.slice(-limit);
  }

  public async createDraft(
    input: ICreateTelegramDraftInput,
  ): Promise<ITelegramPendingDraftRecord> {
    this.seq += 1;
    const id = `draft-${this.seq}`;
    const record: ITelegramPendingDraftRecord = {
      id,
      studioId: input.studioId,
      chatId: input.chatId,
      replyMessageId: input.replyMessageId,
      createdByUserId: input.createdByUserId,
      suggestedProjectId: input.suggestedProjectId,
      title: input.title,
      summary: input.summary,
      rawText: input.rawText,
      sender: input.sender,
      suggestedTaskType: input.suggestedTaskType,
      suggestedDeadline: input.suggestedDeadline,
      files: [...input.files],
      expiresAt: input.expiresAt,
      createdAt: NOW,
    };
    this.drafts.set(id, record);
    return record;
  }

  public async findDraftById(draftId: string): Promise<ITelegramPendingDraftRecord | null> {
    const row = this.drafts.get(draftId);
    if (!row || row.expiresAt <= new Date()) return null;
    return row;
  }

  public async updateDraftProject(
    draftId: string,
    projectId: string,
  ): Promise<ITelegramPendingDraftRecord | null> {
    const existing = this.drafts.get(draftId);
    if (!existing) return null;
    const updated: ITelegramPendingDraftRecord = { ...existing, suggestedProjectId: projectId };
    this.drafts.set(draftId, updated);
    return updated;
  }

  public async claimDraftById(draftId: string): Promise<boolean> {
    return this.drafts.delete(draftId);
  }

  public async deleteDraft(draftId: string): Promise<void> {
    this.drafts.delete(draftId);
  }
}

class FakeTelegramClient implements ITelegramClient {
  public configured = true;
  public botUsername: string | null = 'hlopushka_bot';
  public readonly sentMessages: ISendTelegramMessageInput[] = [];
  public readonly editedMessages: IEditTelegramMessageInput[] = [];
  public readonly callbackAnswers: Array<{ id: string; text?: string }> = [];
  public readonly downloadedFileIds: string[] = [];
  public readonly downloadCalls: Array<{
    fileId: string;
    options?: ITelegramDownloadFileOptions;
  }> = [];
  public readonly filePayloads = new Map<string, Buffer>();
  public readonly pollingSignals: AbortSignal[] = [];
  public sendMessageDelayMs = 0;
  private msgSeq = 100;

  public isConfigured(): boolean {
    return this.configured;
  }

  public async sendMessage(input: ISendTelegramMessageInput): Promise<{ messageId: number }> {
    if (this.sendMessageDelayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, this.sendMessageDelayMs));
    }
    this.sentMessages.push(input);
    this.msgSeq += 1;
    return { messageId: this.msgSeq };
  }

  public async editMessageText(input: IEditTelegramMessageInput): Promise<void> {
    this.editedMessages.push(input);
  }

  public async answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
    this.callbackAnswers.push({ id: callbackQueryId, text });
  }

  public async downloadFile(
    fileId: string,
    options?: ITelegramDownloadFileOptions,
  ): Promise<IDownloadedTelegramFile> {
    this.downloadedFileIds.push(fileId);
    this.downloadCalls.push({ fileId, ...(options ? { options } : {}) });
    const buffer = this.filePayloads.get(fileId) ?? Buffer.from('fake-file-bytes');
    return { buffer, sizeBytes: buffer.length };
  }

  public async getBotUsername(): Promise<string | null> {
    return this.botUsername;
  }

  public async getUpdates(
    _offset?: number,
    _timeoutSeconds?: number,
    signal?: AbortSignal,
  ): Promise<ITelegramUpdate[]> {
    if (signal) {
      this.pollingSignals.push(signal);
      await new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    }
    return [];
  }

  public dispose(): void {
    // noop
  }
}

class FakeAiAnalyzer implements IAiMessageAnalyzer {
  public readonly providerName = 'heuristic' as const;
  public readonly modelName = 'local-heuristic';
  public readonly calls: IAiMessageAnalysisInput[] = [];
  public nextResult: IAiMessageAnalysisResult = {
    title: 'Правки по титрам тизера',
    summary: 'Увеличить кегль финального титра и подправить цвет',
    suggestedProjectId: PROJECT_1,
    suggestedTaskType: TaskType.COLOR,
    suggestedDeadline: new Date('2026-12-20T00:00:00.000Z'),
  };

  public async analyze(input: IAiMessageAnalysisInput): Promise<IAiMessageAnalysisResult> {
    this.calls.push(input);
    return this.nextResult;
  }
}

class FakeAiService {
  public readonly resolvedForStudios: string[] = [];

  constructor(private readonly analyzer: IAiMessageAnalyzer) {}

  public async resolveAnalyzerForStudio(studioId: string): Promise<IAiMessageAnalyzer> {
    this.resolvedForStudios.push(studioId);
    return this.analyzer;
  }
}

class FakeInboxRepository {
  public readonly createdItems: CreateInboxItemData[] = [];
  private seq = 0;

  public async create(data: CreateInboxItemData): Promise<InboxItemRecord> {
    this.createdItems.push(data);
    this.seq += 1;
    return new InboxItemRecord(
      `inbox-${this.seq}`,
      data.studioId,
      data.projectId,
      data.source,
      data.title,
      data.summary,
      data.rawText,
      data.sender,
      data.status,
      null,
      { id: data.createdById, name: 'Пользователь' },
      [],
      NOW,
      NOW,
    );
  }
}

class FakeInboxService {
  public readonly convertCalls: Array<{
    projectId: string;
    itemId: string;
    headId: string;
    dto: ConvertInboxItemToTaskDto;
  }> = [];

  public async convertToTask(
    projectId: string,
    itemId: string,
    headId: string,
    dto: ConvertInboxItemToTaskDto,
  ): Promise<ConvertInboxItemResultDto> {
    this.convertCalls.push({ projectId, itemId, headId, dto });
    return {
      item: {
        id: itemId,
        studioId: STUDIO_ID,
        projectId,
        source: InboxSource.TELEGRAM,
        title: dto.title ?? 'Материал',
        summary: null,
        rawText: null,
        sender: null,
        status: InboxStatus.CONVERTED,
        taskId: 'task-1',
        createdBy: { id: headId, name: 'Аня Руководитель' },
        attachments: [],
        createdAt: NOW.toISOString(),
        updatedAt: NOW.toISOString(),
      },
      task: {
        id: 'task-1',
        title: dto.title ?? 'Материал',
        description: dto.description ?? null,
        type: dto.type ?? TaskType.OTHER,
        stage: Stage.TODO,
        rank: 'a0',
        priority: Priority.MEDIUM,
        assignee: null,
        deadline: dto.deadline ?? null,
        authorId: headId,
        version: 0,
        isOverdue: false,
        createdAt: NOW.toISOString(),
        updatedAt: NOW.toISOString(),
      },
    };
  }
}

class FakeAttachmentsRepository {
  public readonly created: CreateAttachmentData[] = [];
  private seq = 0;

  public async create(data: CreateAttachmentData): Promise<AttachmentRecord> {
    this.created.push(data);
    this.seq += 1;
    return {
      id: `att-${this.seq}`,
      projectId: data.projectId,
      taskId: data.taskId ?? null,
      inboxItemId: data.inboxItemId ?? null,
      provider: data.provider,
      providerFileId: data.providerFileId,
      name: data.name,
      relativePath: data.relativePath ?? null,
      folderWebViewLink: data.folderWebViewLink ?? null,
      mimeType: data.mimeType,
      sizeBytes: data.sizeBytes,
      webViewLink: data.webViewLink,
      uploadedBy: { id: data.uploadedById, name: 'Пользователь' },
      createdAt: NOW,
    };
  }
}

class FakeStorageProvider implements IStorageProvider {
  public readonly provider = StorageProvider.LOCAL_DEV;
  public readonly ensuredFolders: IEnsureProjectFolderInput[] = [];
  public readonly uploadedFiles: IUploadFileInput[] = [];
  public readonly deletedFiles: string[] = [];

  public async ensureProjectFolder(input: IEnsureProjectFolderInput): Promise<IStorageFolderMeta> {
    this.ensuredFolders.push(input);
    return {
      folderId: `folder-${input.projectId}-${input.subfolder ?? 'root'}`,
      name: input.subfolder ?? input.projectTitle,
    };
  }

  public async uploadFile(input: IUploadFileInput): Promise<IUploadedFileResult> {
    this.uploadedFiles.push(input);
    return {
      provider: this.provider,
      providerFileId: `stored-${this.uploadedFiles.length}`,
      webViewLink: `http://localhost:4000/api/storage/dev-files/stored-${this.uploadedFiles.length}`,
      sizeBytes: input.buffer.length,
    };
  }

  public async initiateResumableUpload(): Promise<never> {
    throw new Error('Not implemented in test stub');
  }

  public async verifyResumableUpload(): Promise<never> {
    throw new Error('Not implemented in test stub');
  }

  public async abortResumableUpload(): Promise<void> {
    // noop
  }

  public async deleteFile(providerFileId: string): Promise<void> {
    this.deletedFiles.push(providerFileId);
  }

  public invalidateStudioCache(): void {
    // noop
  }

  public dispose(): void {
    // noop
  }
}

class FakeStorageService {
  public readonly provider = new FakeStorageProvider();

  public async resolveProviderForStudio(): Promise<IResolvedStorageProvider> {
    const credentials: IStorageCredentials = { provider: StorageProvider.LOCAL_DEV };
    return { provider: this.provider, credentials };
  }
}

function makeConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    port: 4000,
    databaseUrl: 'postgresql://localhost:5432/hlopushka',
    jwtAccessSecret: 'a'.repeat(32),
    jwtRefreshSecret: 'b'.repeat(32),
    encryptionKey: 'c'.repeat(32),
    frontendOrigin: 'http://localhost:3000',
    publicApiUrl: 'http://localhost:4000/api',
    storageMaxUploadBytes: 50 * 1024 * 1024,
    storageMaxResumableUploadBytes: 1024 * 1024 * 1024,
    googleDrive: null,
    telegram: {
      botToken: '123456:TEST_TOKEN',
      botUsername: 'hlopushka_bot',
      webhookSecret: WEBHOOK_SECRET,
      apiBaseUrl: 'https://api.telegram.org',
      pollingEnabled: false,
    },
    gemini: null,
    geminiBaseUrl: 'https://generativelanguage.googleapis.com',
    geminiAllowServerFallback: false,
    smtp: null,
    isProduction: false,
    ...overrides,
  };
}

describe('TelegramService', () => {
  let repo: FakeTelegramRepository;
  let telegram: FakeTelegramClient;
  let ai: FakeAiAnalyzer;
  let aiService: FakeAiService;
  let inboxRepo: FakeInboxRepository;
  let inboxService: FakeInboxService;
  let attachmentsRepo: FakeAttachmentsRepository;
  let storage: FakeStorageService;
  let boardEvents: BoardEventBus;
  let publishedBoardEvents: BoardEvent[];
  let service: TelegramService;

  const createService = (
    config: AppConfig = makeConfig(),
    events: BoardEventBus | undefined = boardEvents,
  ): TelegramService =>
    new TelegramService(
      repo as unknown as TelegramRepository,
      telegram,
      aiService as unknown as AiService,
      inboxRepo as unknown as InboxRepository,
      inboxService as unknown as InboxService,
      attachmentsRepo as unknown as AttachmentsRepository,
      storage as unknown as StorageService,
      config,
      events,
    );

  beforeEach(() => {
    repo = new FakeTelegramRepository();
    telegram = new FakeTelegramClient();
    ai = new FakeAiAnalyzer();
    aiService = new FakeAiService(ai);
    inboxRepo = new FakeInboxRepository();
    inboxService = new FakeInboxService();
    attachmentsRepo = new FakeAttachmentsRepository();
    storage = new FakeStorageService();
    boardEvents = new BoardEventBus();
    publishedBoardEvents = [];
    const observer: IObserver<BoardEvent> = {
      update: async (event: BoardEvent): Promise<void> => {
        publishedBoardEvents.push(event);
      },
    };
    boardEvents.subscribe(observer);
    service = createService();
    service.setPrivateBatchDebounceMs(0);
  });

  afterEach(() => {
    service.onModuleDestroy();
  });

  describe('verifyWebhookSecret', () => {
    it('пропускает корректный секрет из config.telegram.webhookSecret', () => {
      expect(() => service.verifyWebhookSecret(WEBHOOK_SECRET)).not.toThrow();
    });

    it('НИКОГДА не использует encryptionKey как fallback при config.telegram === null или пустом webhookSecret', () => {
      const nullTelegramCfg = makeConfig({ telegram: null });
      const svcNull = createService(nullTelegramCfg);
      expect(() => svcNull.verifyWebhookSecret(nullTelegramCfg.encryptionKey)).toThrow(
        AccessDeniedException,
      );
      expect(() => svcNull.verifyWebhookSecret(WEBHOOK_SECRET)).toThrow(AccessDeniedException);

      const emptySecretCfg = makeConfig({
        telegram: {
          botToken: '123456:TEST_TOKEN',
          botUsername: 'hlopushka_bot',
          webhookSecret: '',
          apiBaseUrl: 'https://api.telegram.org',
          pollingEnabled: false,
        },
      });
      const svcEmpty = createService(emptySecretCfg);
      expect(() => svcEmpty.verifyWebhookSecret(emptySecretCfg.encryptionKey)).toThrow(
        AccessDeniedException,
      );
    });

    it.each([undefined, '', '   ', 'wrong-secret', `${WEBHOOK_SECRET}x`])(
      'отклоняет отсутствующий или неверный секрет (%s) с TELEGRAM_WEBHOOK_FORBIDDEN',
      (badSecret) => {
        try {
          service.verifyWebhookSecret(badSecret);
          fail('Ожидалось исключение AccessDeniedException');
        } catch (error: unknown) {
          expect(error).toBeInstanceOf(AccessDeniedException);
          expect(error).toMatchObject({ code: ErrorCodes.TELEGRAM_WEBHOOK_FORBIDDEN });
        }
      },
    );
  });

  describe('JWT API status & codes', () => {
    it('возвращает статус пользователя, генерирует deepLinkUrl и переключает уведомления', async () => {
      const status = await service.getMyStatus(HEAD_ID);
      expect(status).toEqual({
        linked: true,
        telegramUsername: 'anya_head',
        notificationsEnabled: true,
        botConfigured: true,
        botUsername: 'hlopushka_bot',
      });

      const codeDto = await service.createUserLinkCode(MEMBER_UNLINKED_ID);
      expect(codeDto.command).toBe(`/start ${codeDto.code}`);
      expect(codeDto.deepLinkUrl).toBe(`https://t.me/hlopushka_bot?start=${codeDto.code}`);

      const muted = await service.updateMyNotifications(HEAD_ID, false);
      expect(muted.notificationsEnabled).toBe(false);

      await service.unlinkMyAccount(HEAD_ID);
      const afterUnlink = await service.getMyStatus(HEAD_ID);
      expect(afterUnlink.linked).toBe(false);
    });

    it('возвращает статус студии с aiProvider, aiModel и привязанными чатами', async () => {
      const studioCode = await service.createStudioChatLinkCode(STUDIO_ID, HEAD_ID);
      expect(studioCode.command).toBe(`/link ${studioCode.code}`);
      expect(studioCode.deepLinkUrl).toBeNull();

      await repo.upsertStudioChatLink({
        studioId: STUDIO_ID,
        chatId: BigInt(GROUP_CHAT_ID),
        title: 'Рабочий чат',
        linkedById: HEAD_ID,
      });

      const studioStatus = await service.getStudioStatus(STUDIO_ID);
      expect(studioStatus.aiProvider).toBe('heuristic');
      expect(studioStatus.aiModel).toBe('local-heuristic');
      expect(studioStatus.chats).toHaveLength(1);
      expect(studioStatus.chats[0]?.chatId).toBe(String(GROUP_CHAT_ID));
    });
  });

  describe('/start <code> (личная привязка)', () => {
    it('привязывает Telegram-аккаунт по валидному одноразовому коду и не даёт использовать код повторно', async () => {
      const codeDto = await service.createUserLinkCode(MEMBER_UNLINKED_ID);

      await service.handleUpdate({
        update_id: 1,
        message: {
          message_id: 10,
          from: { id: 7777, first_name: 'Гриша', username: 'grisha_snd' },
          chat: { id: 7777, type: 'private' },
          text: `/start ${codeDto.code}`,
        },
      });

      const linked = await repo.findUserTelegram(MEMBER_UNLINKED_ID);
      expect(linked?.telegramUserId).toBe(BigInt(7777));
      expect(linked?.telegramUsername).toBe('grisha_snd');
      expect(telegram.sentMessages[0]?.text).toContain('Telegram привязан к аккаунту «Гриша Звук»');

      // Повторное использование того же кода отклоняется.
      await service.handleUpdate({
        update_id: 2,
        message: {
          message_id: 11,
          from: { id: 8888, first_name: 'Чужой' },
          chat: { id: 8888, type: 'private' },
          text: `/start ${codeDto.code}`,
        },
      });
      expect(telegram.sentMessages[1]?.text).toContain('недействителен или истёк');
    });

    it('вежливо отклоняет несуществующий код привязки', async () => {
      await service.handleUpdate({
        update_id: 3,
        message: {
          message_id: 12,
          from: { id: 9999, first_name: 'Гость' },
          chat: { id: 9999, type: 'private' },
          text: '/start INVALIDCODE99',
        },
      });

      expect(telegram.sentMessages).toHaveLength(1);
      expect(telegram.sentMessages[0]?.text).toContain('недействителен или истёк');
    });

    it('отклоняет /start <code> в групповом чате и не сжигает одноразовый код (#35)', async () => {
      const codeDto = await service.createUserLinkCode(MEMBER_UNLINKED_ID);

      await service.handleUpdate({
        update_id: 4,
        message: {
          message_id: 13,
          from: { id: 7777, first_name: 'Гриша' },
          chat: { id: GROUP_CHAT_ID, type: 'supergroup', title: 'Общий чат' },
          text: `/start ${codeDto.code}`,
        },
      });

      expect(telegram.sentMessages[0]?.text).toContain('личном чате');
      expect((await repo.findUserTelegram(MEMBER_UNLINKED_ID))?.telegramUserId).toBeNull();
      expect(await repo.findValidLinkCode(codeDto.code, TelegramLinkKind.USER)).not.toBeNull();
    });

    it('не позволяет угнать Telegram-аккаунт, уже привязанный к другому пользователю (#35)', async () => {
      const codeDto = await service.createUserLinkCode(MEMBER_UNLINKED_ID);

      await service.handleUpdate({
        update_id: 5,
        message: {
          message_id: 14,
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          chat: { id: HEAD_TG_ID, type: 'private' },
          text: `/start ${codeDto.code}`,
        },
      });

      expect(telegram.sentMessages[0]?.text).toContain(
        'уже привязан к другому профилю Хлопушки',
      );
      expect((await repo.findUserTelegram(HEAD_ID))?.telegramUserId).toBe(BigInt(HEAD_TG_ID));
      expect((await repo.findUserTelegram(MEMBER_UNLINKED_ID))?.telegramUserId).toBeNull();
    });
  });

  describe('/link <code> (привязка группового чата студии)', () => {
    it('разрешает привязку группы руководителю (HEAD) и отклоняет обычного сотрудника (MEMBER)', async () => {
      const codeDto = await service.createStudioChatLinkCode(STUDIO_ID, HEAD_ID);

      // Попытка от MEMBER отклоняется и НЕ сжигает одноразовый код.
      await service.handleUpdate({
        update_id: 10,
        message: {
          message_id: 20,
          from: { id: MEMBER_TG_ID, first_name: 'Боря' },
          chat: { id: GROUP_CHAT_ID, type: 'supergroup', title: 'Артленд Продакшн' },
          text: `/link ${codeDto.code}`,
        },
      });

      expect(await repo.findChatByTelegramChatId(BigInt(GROUP_CHAT_ID))).toBeNull();
      expect(telegram.sentMessages[0]?.text).toContain('только руководитель студии');

      // Теперь HEAD использует тот же код и успешно привязывает чат.
      await service.handleUpdate({
        update_id: 11,
        message: {
          message_id: 21,
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          chat: { id: GROUP_CHAT_ID, type: 'supergroup', title: 'Артленд Продакшн' },
          text: `/link@hlopushka_bot ${codeDto.code}`,
        },
      });

      const chatLink = await repo.findChatByTelegramChatId(BigInt(GROUP_CHAT_ID));
      expect(chatLink).not.toBeNull();
      expect(chatLink?.studioId).toBe(STUDIO_ID);
      expect(chatLink?.title).toBe('Артленд Продакшн');
      expect(telegram.sentMessages[1]?.text).toContain('Чат привязан к студии');
    });

    it('блокирует межстудийный перехват уже привязанного группового чата (#4/#36)', async () => {
      const OTHER_STUDIO_ID = '99999999-9999-4999-8999-999999999999';
      repo.studioRoles.set(`${OTHER_STUDIO_ID}:${HEAD_ID}`, StudioRole.HEAD);

      await repo.upsertStudioChatLink({
        studioId: STUDIO_ID,
        chatId: BigInt(GROUP_CHAT_ID),
        title: 'Чат Студии 1',
        linkedById: HEAD_ID,
      });

      const otherCode = await service.createStudioChatLinkCode(OTHER_STUDIO_ID, HEAD_ID);

      await service.handleUpdate({
        update_id: 12,
        message: {
          message_id: 22,
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          chat: { id: GROUP_CHAT_ID, type: 'supergroup', title: 'Попытка перехвата' },
          text: `/link ${otherCode.code}`,
        },
      });

      expect(telegram.sentMessages[0]?.text).toContain('уже привязан к другой студии');
      const currentLink = await repo.findChatByTelegramChatId(BigInt(GROUP_CHAT_ID));
      expect(currentLink?.studioId).toBe(STUDIO_ID);
    });
  });

  describe('буферизация обычных групповых сообщений без вызова ИИ', () => {
    it('складывает некомандные сообщения привязанной группы в буфер и НЕ вызывает AI', async () => {
      await repo.upsertStudioChatLink({
        studioId: STUDIO_ID,
        chatId: BigInt(GROUP_CHAT_ID),
        title: 'Рабочий чат',
        linkedById: HEAD_ID,
      });

      await service.handleUpdate({
        update_id: 20,
        message: {
          message_id: 30,
          date: 1797357600,
          from: { id: MEMBER_TG_ID, first_name: 'Боря', username: 'borya_edit' },
          chat: { id: GROUP_CHAT_ID, type: 'supergroup', title: 'Рабочий чат' },
          text: 'Клиент просит поменять музыку в финале',
        },
      });

      expect(ai.calls).toHaveLength(0);
      expect(telegram.sentMessages).toHaveLength(0);
      expect(repo.buffer).toHaveLength(1);
      expect(repo.buffer[0]?.text).toBe('Клиент просит поменять музыку в финале');
    });
  });

  describe('команда /add и личные сообщения', () => {
    beforeEach(async () => {
      await repo.upsertStudioChatLink({
        studioId: STUDIO_ID,
        chatId: BigInt(GROUP_CHAT_ID),
        title: 'Рабочий чат',
        linkedById: HEAD_ID,
      });
    });

    it('/add реплаем разбирает исходное сообщение и вложение, создаёт черновик и шлёт inline-клавиатуру', async () => {
      await service.handleUpdate({
        update_id: 30,
        message: {
          message_id: 41,
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          chat: { id: GROUP_CHAT_ID, type: 'supergroup', title: 'Рабочий чат' },
          text: '/add Артленд',
          reply_to_message: {
            message_id: 40,
            date: 1797357610,
            from: { id: 5555, first_name: 'Клиент' },
            chat: { id: GROUP_CHAT_ID, type: 'supergroup' },
            caption: 'Сделайте титры крупнее на 01:15',
            document: {
              file_id: 'doc-file-1',
              file_name: 'edits.pdf',
              mime_type: 'application/pdf',
              file_size: 4096,
            },
          },
        },
      });

      expect(ai.calls).toHaveLength(1);
      expect(ai.calls[0]?.projectHint).toBe('Артленд');
      expect(ai.calls[0]?.messages).toHaveLength(1);
      expect(ai.calls[0]?.messages[0]?.text).toBe('Сделайте титры крупнее на 01:15');
      expect(ai.calls[0]?.messages[0]?.attachmentNames).toEqual(['edits.pdf']);

      expect(repo.drafts.size).toBe(1);
      const draft = [...repo.drafts.values()][0];
      expect(draft?.files).toHaveLength(1);
      expect(draft?.files[0]?.fileId).toBe('doc-file-1');

      expect(telegram.sentMessages).toHaveLength(1);
      const sent = telegram.sentMessages[0];
      expect(sent?.text).toContain('Правки по титрам тизера');
      const callbackDatas =
        sent?.replyMarkup?.inline_keyboard.flat().map((btn) => btn.callback_data) ?? [];
      expect(callbackDatas).toContain(`tg:save:${draft?.id}`);
      expect(callbackDatas).toContain(`tg:pick:${draft?.id}`);
      expect(callbackDatas).toContain(`tg:task:${draft?.id}`);
      expect(callbackDatas).toContain(`tg:tasknotify:${draft?.id}`);
      expect(callbackDatas).toContain(`tg:cancel:${draft?.id}`);
    });

    it('/add 2 берёт последние 2 сообщения из кольцевого буфера в хронологическом порядке', async () => {
      await service.handleUpdate({
        update_id: 31,
        message: {
          message_id: 50,
          date: 1797357600,
          from: { id: MEMBER_TG_ID, first_name: 'Боря' },
          chat: { id: GROUP_CHAT_ID, type: 'supergroup' },
          text: 'Первое сообщение (не попадёт)',
        },
      });
      await service.handleUpdate({
        update_id: 32,
        message: {
          message_id: 51,
          date: 1797357610,
          from: { id: MEMBER_TG_ID, first_name: 'Боря' },
          chat: { id: GROUP_CHAT_ID, type: 'supergroup' },
          text: 'Второе сообщение — правка 1',
        },
      });
      await service.handleUpdate({
        update_id: 33,
        message: {
          message_id: 52,
          date: 1797357620,
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          chat: { id: GROUP_CHAT_ID, type: 'supergroup' },
          text: 'Третье сообщение — правка 2',
          photo: [
            { file_id: 'photo-small', width: 320, height: 180, file_size: 1000 },
            { file_id: 'photo-large', width: 1920, height: 1080, file_size: 250000 },
          ],
        },
      });

      expect(ai.calls).toHaveLength(0);

      await service.handleUpdate({
        update_id: 34,
        message: {
          message_id: 53,
          from: { id: MEMBER_TG_ID, first_name: 'Боря' },
          chat: { id: GROUP_CHAT_ID, type: 'supergroup' },
          text: '/add@hlopushka_bot 2 Артленд',
        },
      });

      expect(ai.calls).toHaveLength(1);
      expect(ai.calls[0]?.projectHint).toBe('Артленд');
      expect(ai.calls[0]?.messages.map((m) => m.text)).toEqual([
        'Второе сообщение — правка 1',
        'Третье сообщение — правка 2',
      ]);

      const draft = [...repo.drafts.values()][0];
      expect(draft?.files).toHaveLength(1);
      expect(draft?.files[0]?.fileId).toBe('photo-large');

      // Для MEMBER кнопка «Сразу в задачу» не показывается.
      const callbackDatas =
        telegram.sentMessages[0]?.replyMarkup?.inline_keyboard
          .flat()
          .map((btn) => btn.callback_data) ?? [];
      expect(callbackDatas).not.toContain(`tg:task:${draft?.id}`);
    });

    it('обычное сообщение в личку боту от привязанного пользователя работает так же, как /add', async () => {
      await service.handleUpdate({
        update_id: 35,
        message: {
          message_id: 60,
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          chat: { id: HEAD_TG_ID, type: 'private' },
          forward_sender_name: 'Заказчик Иван',
          text: 'Перешлите, пожалуйста, финальный экспорт до пятницы',
        },
      });

      expect(ai.calls).toHaveLength(1);
      expect(ai.calls[0]?.messages[0]?.senderName).toBe('Заказчик Иван');
      expect(repo.drafts.size).toBe(1);
      expect(telegram.sentMessages).toHaveLength(1);
      expect(telegram.sentMessages[0]?.text).toContain('📋 Новая задача');
      expect(telegram.sentMessages[0]?.text).not.toMatch(/пачк/i);
    });

    it('склеивает 2 последовательных пересланных сообщения в личке в один черновик и прикрепляет ссылку Google Диска как EXTERNAL_LINK', async () => {
      const driveUrl = 'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp';
      ai.nextResult = {
        title: 'Звук Артленд!',
        summary: 'Павел: Звук Артленд!',
        suggestedProjectId: PROJECT_1,
        suggestedTaskType: TaskType.SOUND,
        suggestedDeadline: null,
      };
      service.setPrivateBatchDebounceMs(30);

      await service.handleUpdate({
        update_id: 36,
        message: {
          message_id: 61,
          date: 1797357630,
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          chat: { id: HEAD_TG_ID, type: 'private' },
          forward_sender_name: 'Павел',
          text: 'Звук Артленд!',
        },
      });
      await service.handleUpdate({
        update_id: 37,
        message: {
          message_id: 62,
          date: 1797357631,
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          chat: { id: HEAD_TG_ID, type: 'private' },
          forward_sender_name: 'Павел',
          text: driveUrl,
        },
      });

      // Пока окно debounce не истекло — ИИ не вызывался и черновик не создан.
      expect(ai.calls).toHaveLength(0);
      expect(repo.drafts.size).toBe(0);

      await new Promise<void>((resolve) => setTimeout(resolve, 80));

      expect(ai.calls).toHaveLength(1);
      expect(ai.calls[0]?.messages.map((m) => m.text)).toEqual(['Звук Артленд!', driveUrl]);
      expect(repo.drafts.size).toBe(1);
      expect(telegram.sentMessages).toHaveLength(1);

      const cardText = telegram.sentMessages[0]?.text ?? '';
      expect(cardText).toContain('📋 Новая задача');
      expect(cardText).toContain('🔗 Ссылок: 1');
      // Дублирующая строка «Павел: Звук Артленд!» не выводится как 📝 summary.
      expect(cardText).not.toContain('📝');
      expect(cardText).not.toMatch(/пачк/i);

      const draft = [...repo.drafts.values()][0];
      expect(draft).toBeDefined();

      await service.handleUpdate({
        update_id: 38,
        callback_query: {
          id: 'cb-save-batch',
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          message: { message_id: 210, chat: { id: HEAD_TG_ID, type: 'private' } },
          data: `tg:save:${draft?.id}`,
        },
      });

      expect(inboxRepo.createdItems).toHaveLength(1);
      expect(attachmentsRepo.created).toHaveLength(1);
      expect(attachmentsRepo.created[0]).toMatchObject({
        projectId: PROJECT_1,
        inboxItemId: 'inbox-1',
        provider: StorageProvider.EXTERNAL_LINK,
        name: 'Google Диск',
        mimeType: 'text/uri-list',
        sizeBytes: 0n,
        webViewLink: driveUrl,
        uploadedById: HEAD_ID,
      });
      expect(telegram.callbackAnswers[0]).toEqual({
        id: 'cb-save-batch',
        text: 'Сохранено в материалы',
      });
      expect(telegram.editedMessages[0]?.text).not.toMatch(/пачк/i);
    });

    it('не использует слово «Пачка» в справке /help и ответах бота', async () => {
      await service.handleUpdate({
        update_id: 39,
        message: {
          message_id: 63,
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          chat: { id: HEAD_TG_ID, type: 'private' },
          text: '/help',
        },
      });

      expect(telegram.sentMessages).toHaveLength(1);
      expect(telegram.sentMessages[0]?.text).not.toMatch(/пачк/i);
      expect(telegram.sentMessages[0]?.text).toContain('в материалы');
    });
  });

  describe('extractUrlsFromText', () => {
    it('извлекает уникальные http/https ссылки, обрезает знаки препинания и именует известные сервисы', () => {
      const text = [
        'Папка: https://drive.google.com/drive/folders/abc123,',
        'дубль: (https://drive.google.com/drive/folders/abc123).',
        'Сценарий: https://docs.google.com/document/d/42!',
        'Яндекс: https://disk.yandex.ru/d/xyz789;',
        'Ревью: https://app.frame.io/presentations/999)',
        'Референс: https://vimeo.com/123456',
      ].join('\n');

      expect(extractUrlsFromText(text)).toEqual([
        { url: 'https://drive.google.com/drive/folders/abc123', name: 'Google Диск' },
        { url: 'https://docs.google.com/document/d/42', name: 'Google Документы' },
        { url: 'https://disk.yandex.ru/d/xyz789', name: 'Яндекс Диск' },
        { url: 'https://app.frame.io/presentations/999', name: 'Frame.io' },
        { url: 'https://vimeo.com/123456', name: 'vimeo.com' },
      ]);
    });
  });

  describe('inline-кнопки (callback_query)', () => {
    beforeEach(async () => {
      await repo.upsertStudioChatLink({
        studioId: STUDIO_ID,
        chatId: BigInt(GROUP_CHAT_ID),
        title: 'Рабочий чат',
        linkedById: HEAD_ID,
      });
    });

    const seedDraft = async (overrides: Partial<ICreateTelegramDraftInput> = {}): Promise<string> => {
      const draft = await repo.createDraft({
        studioId: STUDIO_ID,
        chatId: BigInt(GROUP_CHAT_ID),
        replyMessageId: 100,
        createdByUserId: MEMBER_ID,
        suggestedProjectId: PROJECT_1,
        title: 'Правки по титрам тизера',
        summary: 'Увеличить кегль финального титра',
        rawText: 'Клиент: увеличьте шрифт',
        sender: 'Клиент',
        suggestedTaskType: TaskType.COLOR,
        suggestedDeadline: new Date('2026-12-20T00:00:00.000Z'),
        files: [
          {
            fileId: 'tg-file-42',
            fileName: 'reference.png',
            mimeType: 'image/png',
            fileSize: 1234,
          },
        ],
        expiresAt: new Date(Date.now() + 60_000),
        ...overrides,
      });
      return draft.id;
    };

    it('tg:save создаёт InboxItem (source = TELEGRAM), загружает файл в папку Telegram и удаляет черновик', async () => {
      const draftId = await seedDraft();
      telegram.filePayloads.set('tg-file-42', Buffer.from('png-binary-content'));

      await service.handleUpdate({
        update_id: 40,
        callback_query: {
          id: 'cb-save-1',
          from: { id: MEMBER_TG_ID, first_name: 'Боря' },
          message: { message_id: 201, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
          data: `tg:save:${draftId}`,
        },
      });

      expect(inboxRepo.createdItems).toHaveLength(1);
      expect(inboxRepo.createdItems[0]).toMatchObject({
        studioId: STUDIO_ID,
        projectId: PROJECT_1,
        source: InboxSource.TELEGRAM,
        status: InboxStatus.NEW,
        title: 'Правки по титрам тизера',
        createdById: MEMBER_ID,
      });

      expect(telegram.downloadedFileIds).toEqual(['tg-file-42']);
      expect(storage.provider.ensuredFolders).toHaveLength(1);
      expect(storage.provider.ensuredFolders[0]?.subfolder).toBe('Telegram');
      expect(storage.provider.uploadedFiles).toHaveLength(1);
      expect(storage.provider.uploadedFiles[0]?.fileName).toBe('reference.png');

      expect(attachmentsRepo.created).toHaveLength(1);
      expect(attachmentsRepo.created[0]).toMatchObject({
        projectId: PROJECT_1,
        inboxItemId: 'inbox-1',
        name: 'reference.png',
        mimeType: 'image/png',
      });

      expect(repo.drafts.has(draftId)).toBe(false);
      // При наличии файлов сначала отправляется мгновенный прогресс-отклик и обновление карточки.
      expect(telegram.callbackAnswers).toEqual([
        {
          id: 'cb-save-1',
          text: '⏳ Загружаем файлы…',
        },
      ]);
      expect(telegram.editedMessages).toHaveLength(2);
      expect(telegram.editedMessages[0]?.text).toBe(
        '⏳ Сохраняем материал и загружаем файлы (1)…',
      );
      expect(telegram.editedMessages[1]?.text).toContain('Сохранено в проект «Артленд тизер»');
      expect(telegram.editedMessages[1]?.text).toContain(
        `http://localhost:3000/projects/${PROJECT_1}/materials`,
      );
      expect(telegram.editedMessages[1]?.text).not.toMatch(/пачк/i);
    });

    it('tg:task позволяет HEAD сразу создать задачу, но блокирует MEMBER', async () => {
      const draftId = await seedDraft({ files: [] });

      // MEMBER заблокирован.
      await service.handleUpdate({
        update_id: 41,
        callback_query: {
          id: 'cb-task-member',
          from: { id: MEMBER_TG_ID, first_name: 'Боря' },
          message: { message_id: 202, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
          data: `tg:task:${draftId}`,
        },
      });

      expect(inboxService.convertCalls).toHaveLength(0);
      expect(repo.drafts.has(draftId)).toBe(true);
      expect(telegram.callbackAnswers[0]?.text).toContain('только руководитель студии');

      // HEAD успешно конвертирует материал в задачу.
      await service.handleUpdate({
        update_id: 42,
        callback_query: {
          id: 'cb-task-head',
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          message: { message_id: 202, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
          data: `tg:task:${draftId}`,
        },
      });

      expect(inboxRepo.createdItems).toHaveLength(1);
      expect(inboxService.convertCalls).toHaveLength(1);
      expect(inboxService.convertCalls[0]).toMatchObject({
        projectId: PROJECT_1,
        headId: HEAD_ID,
        dto: {
          title: 'Правки по титрам тизера',
          type: TaskType.COLOR,
          deadline: '2026-12-20T00:00:00.000Z',
        },
      });
      expect(repo.drafts.has(draftId)).toBe(false);
      expect(telegram.editedMessages[0]?.text).toContain('Задача создана в проекте');
      expect(telegram.editedMessages[0]?.text).toContain(`/projects/${PROJECT_1}/board`);
    });

    it('tg:notify уведомляет только других участников проекта с привязанным Telegram и notificationsEnabled = true', async () => {
      const draftId = await seedDraft({ files: [] });

      await service.handleUpdate({
        update_id: 43,
        callback_query: {
          id: 'cb-notify-1',
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          message: { message_id: 203, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
          data: `tg:notify:${draftId}`,
        },
      });

      // Уведомление должен получить только MEMBER_ID (Боря):
      // HEAD_ID — сам автор нажатия, MEMBER_MUTED_ID — выключил уведомления, MEMBER_UNLINKED_ID — без Telegram.
      expect(telegram.sentMessages).toHaveLength(1);
      expect(telegram.sentMessages[0]?.chatId).toBe(BigInt(MEMBER_TG_ID));
      expect(telegram.sentMessages[0]?.text).toContain('Новый материал в проекте «Артленд тизер»');
      expect(telegram.editedMessages[0]?.text).toContain('Уведомлено участников: 1');
    });

    it('tg:pick формирует callback_data <= 64 байт (tg:p:<draftId>:<short8>) и выбирает проект как по tg:p, так и по legacy tg:proj', async () => {
      const uuidDraftId = '55555555-5555-4555-8555-555555555555';
      const seededId = await seedDraft({ files: [] });
      const seededRecord = repo.drafts.get(seededId);
      expect(seededRecord).toBeDefined();
      repo.drafts.delete(seededId);
      repo.drafts.set(uuidDraftId, { ...seededRecord!, id: uuidDraftId });

      await service.handleUpdate({
        update_id: 44,
        callback_query: {
          id: 'cb-pick-1',
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          message: { message_id: 204, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
          data: `tg:pick:${uuidDraftId}`,
        },
      });

      const pickerButtons =
        telegram.editedMessages[0]?.replyMarkup?.inline_keyboard
          .flat()
          .map((btn) => btn.callback_data) ?? [];

      // Каждая кнопка строго укладывается в лимит Telegram Bot API (64 байта).
      for (const cbData of pickerButtons) {
        expect(Buffer.byteLength(cbData, 'utf8')).toBeLessThanOrEqual(64);
      }

      const shortProject1 = PROJECT_1.slice(0, 8);
      const shortProject2 = PROJECT_2.slice(0, 8);
      expect(pickerButtons).toContain(`tg:p:${uuidDraftId}:${shortProject1}`);
      expect(pickerButtons).toContain(`tg:p:${uuidDraftId}:${shortProject2}`);
      expect(pickerButtons).toContain(`tg:back:${uuidDraftId}`);

      await service.handleUpdate({
        update_id: 45,
        callback_query: {
          id: 'cb-proj-2',
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          message: { message_id: 204, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
          data: `tg:p:${uuidDraftId}:${shortProject2}`,
        },
      });

      expect((await repo.findDraftById(uuidDraftId))?.suggestedProjectId).toBe(PROJECT_2);
      expect(telegram.editedMessages[1]?.text).toContain('Реклама кофе');
      expect(
        telegram.editedMessages[1]?.replyMarkup?.inline_keyboard[0]?.[0]?.text,
      ).toContain('Реклама кофе');

      // Обратная совместимость со старым форматом tg:proj:<draftId>:<fullProjectId>.
      await service.handleUpdate({
        update_id: 46,
        callback_query: {
          id: 'cb-proj-legacy',
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          message: { message_id: 204, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
          data: `tg:proj:${uuidDraftId}:${PROJECT_1}`,
        },
      });

      expect((await repo.findDraftById(uuidDraftId))?.suggestedProjectId).toBe(PROJECT_1);
    });

    it('handleCallbackQuery всегда отвечает на callback_query даже при непредвиденной ошибке', async () => {
      jest.spyOn(repo, 'findDraftById').mockRejectedValueOnce(new Error('DB connection lost'));

      await expect(
        service.handleUpdate({
          update_id: 47,
          callback_query: {
            id: 'cb-error-1',
            from: { id: HEAD_TG_ID, first_name: 'Аня' },
            message: { message_id: 206, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
            data: 'tg:pick:55555555-5555-4555-8555-555555555555',
          },
        }),
      ).resolves.toBeUndefined();

      expect(telegram.callbackAnswers).toEqual([
        {
          id: 'cb-error-1',
          text: 'Не удалось выполнить действие',
        },
      ]);
    });

    it('tg:cancel удаляет черновик и обновляет сообщение', async () => {
      const draftId = await seedDraft({ files: [] });

      await service.handleUpdate({
        update_id: 46,
        callback_query: {
          id: 'cb-cancel-1',
          from: { id: MEMBER_TG_ID, first_name: 'Боря' },
          message: { message_id: 205, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
          data: `tg:cancel:${draftId}`,
        },
      });

      expect(repo.drafts.has(draftId)).toBe(false);
      expect(telegram.editedMessages[0]?.text).toBe('❌ Черновик отменён.');
      expect(telegram.callbackAnswers[0]).toEqual({
        id: 'cb-cancel-1',
        text: 'Черновик отменён',
      });
    });

    it('блокирует callback группового черновика после отвязки чата от студии (#34/#78)', async () => {
      const draftId = await seedDraft({ files: [] });
      const linked = await repo.findChatByTelegramChatId(BigInt(GROUP_CHAT_ID));
      expect(linked).not.toBeNull();
      // Удаляем только саму привязку чата (имитируем гонку или старую кнопку).
      repo.chats.delete(linked!.id);

      await service.handleUpdate({
        update_id: 48,
        callback_query: {
          id: 'cb-unlinked',
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          message: { message_id: 207, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
          data: `tg:save:${draftId}`,
        },
      });

      expect(inboxRepo.createdItems).toHaveLength(0);
      expect(telegram.callbackAnswers[0]).toEqual({
        id: 'cb-unlinked',
        text: 'Этот чат больше не привязан к студии',
      });
    });

    it('соблюдает project-level RBAC для MEMBER в ИИ-разборе, выборе проекта и коммите (#37/#39)', async () => {
      // MEMBER состоит в PROJECT_1, но НЕ состоит в PROJECT_2.
      // 1. В ИИ-анализ для MEMBER передаются только доступные ему проекты.
      await service.handleUpdate({
        update_id: 49,
        message: {
          message_id: 70,
          from: { id: MEMBER_TG_ID, first_name: 'Боря' },
          chat: { id: GROUP_CHAT_ID, type: 'supergroup', title: 'Рабочий чат' },
          text: '/add Нужен монтаж ролика',
        },
      });
      expect(ai.calls[0]?.projects.map((p) => p.id)).toEqual([PROJECT_1]);

      // 2. В tg:pick MEMBER видит только PROJECT_1.
      const draftId = await seedDraft({ suggestedProjectId: PROJECT_2, files: [] });
      await service.handleUpdate({
        update_id: 50,
        callback_query: {
          id: 'cb-member-pick',
          from: { id: MEMBER_TG_ID, first_name: 'Боря' },
          message: { message_id: 208, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
          data: `tg:pick:${draftId}`,
        },
      });
      const pickerButtons =
        telegram.editedMessages[0]?.replyMarkup?.inline_keyboard
          .flat()
          .map((btn) => btn.callback_data) ?? [];
      expect(pickerButtons).toContain(`tg:p:${draftId}:${PROJECT_1.slice(0, 8)}`);
      expect(pickerButtons).not.toContain(`tg:p:${draftId}:${PROJECT_2.slice(0, 8)}`);

      // 3. Попытка выбрать PROJECT_2 напрямую по callback_data отклоняется.
      await service.handleUpdate({
        update_id: 51,
        callback_query: {
          id: 'cb-member-select-p2',
          from: { id: MEMBER_TG_ID, first_name: 'Боря' },
          message: { message_id: 208, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
          data: `tg:p:${draftId}:${PROJECT_2.slice(0, 8)}`,
        },
      });
      expect(telegram.callbackAnswers[1]?.text).toContain('не найден или недоступен');

      // 4. Попытка закоммитить черновик, указывающий на PROJECT_2, отклоняется и не сжигает черновик.
      await service.handleUpdate({
        update_id: 52,
        callback_query: {
          id: 'cb-member-commit-p2',
          from: { id: MEMBER_TG_ID, first_name: 'Боря' },
          message: { message_id: 208, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
          data: `tg:save:${draftId}`,
        },
      });
      expect(inboxRepo.createdItems).toHaveLength(0);
      expect(repo.drafts.has(draftId)).toBe(true);
      expect(telegram.callbackAnswers[2]?.text).toContain('нет доступа к выбранному проекту');
    });

    it('атомарно забирает черновик при коммите и предотвращает двойное создание материала (#80)', async () => {
      const draftId = await seedDraft({ files: [] });

      // Имитируем параллельный двойной клик: оба читают черновик, но claimDraftById вернёт true лишь одному.
      const foundDraft = await repo.findDraftById(draftId);
      jest.spyOn(repo, 'findDraftById').mockResolvedValue(foundDraft);

      await Promise.all([
        service.handleUpdate({
          update_id: 53,
          callback_query: {
            id: 'cb-race-1',
            from: { id: HEAD_TG_ID, first_name: 'Аня' },
            message: { message_id: 209, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
            data: `tg:save:${draftId}`,
          },
        }),
        service.handleUpdate({
          update_id: 54,
          callback_query: {
            id: 'cb-race-2',
            from: { id: HEAD_TG_ID, first_name: 'Аня' },
            message: { message_id: 209, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
            data: `tg:save:${draftId}`,
          },
        }),
      ]);

      expect(inboxRepo.createdItems).toHaveLength(1);
      expect(telegram.callbackAnswers.map((a) => a.text)).toContain('Черновик уже обработан');
    });

    it('передаёт maxBytes при загрузке медиа для ИИ (даже если fileSize === 0) и при перекладке в хранилище (#17/#38/#40)', async () => {
      // 1. Для ИИ (провайдер gemini) с fileSize === 0 всё равно передаёт maxBytes = 8 MiB.
      const geminiStub: IAiMessageAnalyzer = {
        providerName: 'gemini',
        modelName: 'gemini-3.5-flash-lite',
        analyze: async () => ai.nextResult,
      };
      aiService = new FakeAiService(geminiStub);
      const limitedConfig = makeConfig({ storageMaxUploadBytes: 512 });
      service = createService(limitedConfig);
      service.setPrivateBatchDebounceMs(0);

      telegram.filePayloads.set('img-unknown-size', Buffer.alloc(128, 1));
      await service.handleUpdate({
        update_id: 55,
        message: {
          message_id: 75,
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          chat: { id: HEAD_TG_ID, type: 'private' },
          caption: 'Скрин с правками',
          photo: [{ file_id: 'img-unknown-size', width: 800, height: 600 }],
        },
      });
      expect(telegram.downloadCalls[0]).toEqual({
        fileId: 'img-unknown-size',
        options: { maxBytes: 8 * 1024 * 1024 },
      });

      // 2. В transferSingleFile файл с fileSize > storageMaxUploadBytes отклоняется без скачивания,
      //    а файл в пределах лимита скачивается с { maxBytes: storageMaxUploadBytes }.
      telegram.downloadCalls.length = 0;
      const draftId = await seedDraft({
        files: [
          {
            fileId: 'too-big-file',
            fileName: 'huge.mov',
            mimeType: 'video/mp4',
            fileSize: 1024,
          },
          {
            fileId: 'ok-file',
            fileName: 'small.png',
            mimeType: 'image/png',
            fileSize: 100,
          },
        ],
      });
      telegram.filePayloads.set('ok-file', Buffer.alloc(100, 2));

      await service.handleUpdate({
        update_id: 56,
        callback_query: {
          id: 'cb-size-limit',
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          message: { message_id: 211, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
          data: `tg:save:${draftId}`,
        },
      });

      expect(telegram.downloadCalls).toEqual([
        { fileId: 'ok-file', options: { maxBytes: 512 } },
      ]);
      expect(storage.provider.uploadedFiles).toHaveLength(1);
      expect(storage.provider.uploadedFiles[0]?.fileName).toBe('small.png');
    });

    it('ограничивает частоту ИИ-разборов (15/мин на пользователя) без вызова анализатора (#41)', async () => {
      for (let i = 1; i <= 15; i += 1) {
        await service.handleUpdate({
          update_id: 100 + i,
          message: {
            message_id: 300 + i,
            from: { id: HEAD_TG_ID, first_name: 'Аня' },
            chat: { id: HEAD_TG_ID, type: 'private' },
            text: `Материал #${i}`,
          },
        });
      }
      expect(ai.calls).toHaveLength(15);

      await service.handleUpdate({
        update_id: 120,
        message: {
          message_id: 320,
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          chat: { id: HEAD_TG_ID, type: 'private' },
          text: 'Материал #16 (должен быть ограничен)',
        },
      });

      expect(ai.calls).toHaveLength(15);
      expect(telegram.sentMessages.at(-1)?.text).toContain('Слишком много запросов');
    });

    it('отправляет уведомления асинхронно (не блокируя callback) и ограничивает частоту рассылки (#42)', async () => {
      telegram.sendMessageDelayMs = 40;
      const draftId = await seedDraft({ files: [] });

      const startedAt = Date.now();
      await service.handleUpdate({
        update_id: 130,
        callback_query: {
          id: 'cb-async-notify',
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          message: { message_id: 220, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
          data: `tg:notify:${draftId}`,
        },
      });
      const elapsedMs = Date.now() - startedAt;

      // Обработчик завершился немедленно, не ожидая задержку 40 мс в sendMessage.
      expect(elapsedMs).toBeLessThan(35);
      expect(telegram.sentMessages).toHaveLength(0);

      await new Promise<void>((resolve) => setTimeout(resolve, 60));
      expect(telegram.sentMessages).toHaveLength(1);
      expect(telegram.sentMessages[0]?.chatId).toBe(BigInt(MEMBER_TG_ID));

      // Проверяем per-actor rate limit (максимум 5 рассылок в минуту на отправителя).
      telegram.sendMessageDelayMs = 0;
      for (let i = 0; i < 4; i += 1) {
        const nextDraft = await seedDraft({ files: [] });
        await service.handleUpdate({
          update_id: 131 + i,
          callback_query: {
            id: `cb-rl-${i}`,
            from: { id: HEAD_TG_ID, first_name: 'Аня' },
            message: { message_id: 221 + i, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
            data: `tg:notify:${nextDraft}`,
          },
        });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
      expect(telegram.sentMessages).toHaveLength(5);

      // 6-я рассылка за минуту подавляется, но материал всё равно сохраняется.
      const sixthDraft = await seedDraft({ files: [] });
      await service.handleUpdate({
        update_id: 140,
        callback_query: {
          id: 'cb-rl-6',
          from: { id: HEAD_TG_ID, first_name: 'Аня' },
          message: { message_id: 230, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
          data: `tg:notify:${sixthDraft}`,
        },
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
      expect(telegram.sentMessages).toHaveLength(5);
      expect(telegram.editedMessages.at(-1)?.text).toContain('Уведомлено участников: 0');
    });

    describe('дополнение существующей задачи (tpick / tpage / ts / ta / tan)', () => {
      const makeUuid = (n: number): string =>
        `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;

      const seedTask = (
        id: string,
        overrides: Partial<IProjectTaskSummary & { version: number }> = {},
      ): IProjectTaskSummary & { version: number } => {
        const task: IProjectTaskSummary & { version: number } = {
          id,
          projectId: PROJECT_1,
          title: `Задача ${id.slice(0, 8)}`,
          stage: Stage.IN_PROGRESS,
          description: null,
          assigneeId: null,
          updatedAt: new Date('2026-12-16T12:00:00.000Z'),
          version: 1,
          ...overrides,
        };
        repo.tasks.set(id, task);
        return task;
      };

      it('показывает кнопку «📎 В существующую задачу» на карточке черновика для HEAD и MEMBER', async () => {
        // HEAD
        await service.handleUpdate({
          update_id: 200,
          message: {
            message_id: 400,
            from: { id: HEAD_TG_ID, first_name: 'Аня' },
            chat: { id: GROUP_CHAT_ID, type: 'supergroup' },
            text: '/add Правки по титрам',
          },
        });
        const headDraft = [...repo.drafts.values()][0]!;
        const headButtons =
          telegram.sentMessages[0]?.replyMarkup?.inline_keyboard.flat() ?? [];
        expect(headButtons).toContainEqual({
          text: '📎 В существующую задачу',
          callback_data: `tg:tpick:${headDraft.id}`,
        });

        // MEMBER
        await service.handleUpdate({
          update_id: 201,
          message: {
            message_id: 401,
            from: { id: MEMBER_TG_ID, first_name: 'Боря' },
            chat: { id: GROUP_CHAT_ID, type: 'supergroup' },
            text: '/add Правки по звуку',
          },
        });
        const memberDraft = [...repo.drafts.values()][1]!;
        const memberButtons =
          telegram.sentMessages[1]?.replyMarkup?.inline_keyboard.flat() ?? [];
        expect(memberButtons).toContainEqual({
          text: '📎 В существующую задачу',
          callback_data: `tg:tpick:${memberDraft.id}`,
        });
      });

      it('tg:tpick и tg:tpage поддерживают пагинацию по 8 задач, порядок этапов, пустой список и RBAC для MEMBER', async () => {
        const uuidDraftId = '55555555-5555-4555-8555-555555555555';
        const seeded = await seedDraft({ files: [] });
        const draftRecord = repo.drafts.get(seeded)!;
        repo.drafts.delete(seeded);
        repo.drafts.set(uuidDraftId, { ...draftRecord, id: uuidDraftId });

        // 1. Пустой список задач -> уведомление в callback_query без редактирования карточки.
        await service.handleUpdate({
          update_id: 210,
          callback_query: {
            id: 'cb-tpick-empty',
            from: { id: HEAD_TG_ID, first_name: 'Аня' },
            message: { message_id: 500, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
            data: `tg:tpick:${uuidDraftId}`,
          },
        });
        expect(telegram.callbackAnswers[0]).toEqual({
          id: 'cb-tpick-empty',
          text: 'В этом проекте пока нет задач',
        });
        expect(telegram.editedMessages).toHaveLength(0);

        // 2. Создаём 10 задач (включая более свежую DONE — она должна быть в конце).
        seedTask(makeUuid(100), {
          title: 'Завершённая свежая задача',
          stage: Stage.DONE,
          updatedAt: new Date('2026-12-17T23:59:00.000Z'),
        });
        for (let i = 1; i <= 9; i += 1) {
          seedTask(makeUuid(i), {
            title: `Активная задача #${i}`,
            stage: i % 3 === 0 ? Stage.REVISIONS : i % 2 === 0 ? Stage.IN_PROGRESS : Stage.TODO,
            updatedAt: new Date(`2026-12-16T10:${String(i).padStart(2, '0')}:00.000Z`),
          });
        }

        // Страница 0 (8 задач + навигация + нижняя строка).
        await service.handleUpdate({
          update_id: 211,
          callback_query: {
            id: 'cb-tpick-page0',
            from: { id: MEMBER_TG_ID, first_name: 'Боря' },
            message: { message_id: 500, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
            data: `tg:tpick:${uuidDraftId}`,
          },
        });

        const page0Markup = telegram.editedMessages[0]?.replyMarkup?.inline_keyboard ?? [];
        const page0Buttons = page0Markup.flat();
        for (const btn of page0Buttons) {
          expect(Buffer.byteLength(btn.callback_data, 'utf8')).toBeLessThanOrEqual(64);
        }
        // На странице 0 ровно 8 задач (активные #9..#2), без DONE.
        const page0TaskBtns = page0Buttons.filter((btn) => btn.callback_data.startsWith('tg:ts:'));
        expect(page0TaskBtns).toHaveLength(8);
        expect(page0TaskBtns[0]?.text).toContain('Активная задача #9');
        expect(page0TaskBtns[0]?.text).toContain('🟠');
        expect(page0Buttons.map((b) => b.callback_data)).toContain(`tg:tpage:${uuidDraftId}:1`);
        expect(page0Buttons.map((b) => b.callback_data)).toContain(`tg:pick:${uuidDraftId}`);
        expect(page0Buttons.map((b) => b.callback_data)).toContain(`tg:back:${uuidDraftId}`);

        // Страница 1 (оставшиеся 2 задачи: активная #1 и DONE).
        await service.handleUpdate({
          update_id: 212,
          callback_query: {
            id: 'cb-tpage-1',
            from: { id: MEMBER_TG_ID, first_name: 'Боря' },
            message: { message_id: 500, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
            data: `tg:tpage:${uuidDraftId}:1`,
          },
        });

        const page1Buttons =
          telegram.editedMessages[1]?.replyMarkup?.inline_keyboard.flat() ?? [];
        const page1TaskBtns = page1Buttons.filter((btn) => btn.callback_data.startsWith('tg:ts:'));
        expect(page1TaskBtns).toHaveLength(2);
        expect(page1TaskBtns[0]?.text).toContain('Активная задача #1');
        expect(page1TaskBtns[1]?.text).toContain('🟢');
        expect(page1TaskBtns[1]?.text).toContain('Завершённая свежая задача');
        expect(page1Buttons.map((b) => b.callback_data)).toContain(`tg:tpage:${uuidDraftId}:0`);

        // 3. RBAC: MEMBER без доступа к PROJECT_2 перенаправляется к выбору доступных проектов.
        const forbiddenDraftId = await seedDraft({ suggestedProjectId: PROJECT_2, files: [] });
        seedTask(makeUuid(200), { projectId: PROJECT_2, title: 'Секретная задача' });

        await service.handleUpdate({
          update_id: 213,
          callback_query: {
            id: 'cb-tpick-rbac',
            from: { id: MEMBER_TG_ID, first_name: 'Боря' },
            message: { message_id: 501, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
            data: `tg:tpick:${forbiddenDraftId}`,
          },
        });

        expect(telegram.editedMessages[2]?.text).toContain('Выберите проект');
        const rbacPickerCallbacks =
          telegram.editedMessages[2]?.replyMarkup?.inline_keyboard
            .flat()
            .map((btn) => btn.callback_data) ?? [];
        expect(rbacPickerCallbacks).toContain(`tg:p:${forbiddenDraftId}:${PROJECT_1.slice(0, 8)}`);
        expect(rbacPickerCallbacks).not.toContain(
          `tg:p:${forbiddenDraftId}:${PROJECT_2.slice(0, 8)}`,
        );
      });

      it('tg:ts показывает карточку подтверждения и соблюдает лимит callback_data <= 64 байт', async () => {
        const uuidDraftId = '66666666-6666-4666-8666-666666666666';
        const seeded = await seedDraft({
          rawText: 'Клиент: проверьте референс https://drive.google.com/drive/folders/abc123',
        });
        const draftRecord = repo.drafts.get(seeded)!;
        repo.drafts.delete(seeded);
        repo.drafts.set(uuidDraftId, { ...draftRecord, id: uuidDraftId });

        const taskId = makeUuid(42);
        seedTask(taskId, {
          title: 'Цветокоррекция финала',
          stage: Stage.REVISIONS,
        });

        await service.handleUpdate({
          update_id: 220,
          callback_query: {
            id: 'cb-ts-1',
            from: { id: MEMBER_TG_ID, first_name: 'Боря' },
            message: { message_id: 510, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
            data: `tg:ts:${uuidDraftId}:${taskId.slice(0, 8)}`,
          },
        });

        const confirmMsg = telegram.editedMessages[0];
        expect(confirmMsg?.text).toContain('📎 Добавить в задачу');
        expect(confirmMsg?.text).toContain('Цветокоррекция финала');
        expect(confirmMsg?.text).toContain('Правки');
        expect(confirmMsg?.text).toContain('Артленд тизер');
        expect(confirmMsg?.text).toContain('📎 Файлов: 1');
        expect(confirmMsg?.text).toContain('🔗 Ссылок: 1');

        const buttons = confirmMsg?.replyMarkup?.inline_keyboard.flat() ?? [];
        const short8 = taskId.slice(0, 8);
        for (const btn of buttons) {
          expect(Buffer.byteLength(btn.callback_data, 'utf8')).toBeLessThanOrEqual(64);
        }
        expect(buttons.map((b) => b.callback_data)).toEqual([
          `tg:ta:${uuidDraftId}:${short8}`,
          `tg:tan:${uuidDraftId}:${short8}`,
          `tg:tpick:${uuidDraftId}`,
          `tg:cancel:${uuidDraftId}`,
        ]);
      });

      it('tg:ta дописывает описание, загружает файлы в Задачи/Telegram, прикрепляет ссылки к taskId, шлёт task.updated и защищает от двойного клика', async () => {
        const taskId = makeUuid(55);
        seedTask(taskId, {
          title: 'Монтаж тизера',
          description: 'Исходное ТЗ по монтажу',
          stage: Stage.IN_PROGRESS,
        });

        const driveUrl = 'https://drive.google.com/file/d/xyz987/view';
        const draftId = await seedDraft({
          summary: 'Увеличить кегль финального титра',
          rawText: `Клиент: правки здесь ${driveUrl}`,
          sender: 'Клиент',
        });
        telegram.filePayloads.set('tg-file-42', Buffer.from('png-binary-content'));

        await service.handleUpdate({
          update_id: 230,
          callback_query: {
            id: 'cb-ta-1',
            from: { id: MEMBER_TG_ID, first_name: 'Боря' },
            message: { message_id: 520, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
            data: `tg:ta:${draftId}:${taskId.slice(0, 8)}`,
          },
        });

        // Черновик удалён, InboxItem не создавался.
        expect(repo.drafts.has(draftId)).toBe(false);
        expect(inboxRepo.createdItems).toHaveLength(0);

        // Описание задачи дополнено с сохранением исходного текста.
        const updatedTask = repo.tasks.get(taskId);
        expect(updatedTask?.description).toContain('Исходное ТЗ по монтажу');
        expect(updatedTask?.description).toContain('--- Дополнение из Telegram (');
        expect(updatedTask?.description).toContain('Клиент) ---');
        expect(updatedTask?.description).toContain('Увеличить кегль финального титра');
        expect(updatedTask?.description).toContain(driveUrl);

        // Файл загружен в Задачи / Telegram и привязан напрямую к taskId (inboxItemId === null).
        expect(storage.provider.ensuredFolders).toHaveLength(1);
        expect(storage.provider.ensuredFolders[0]?.subfolder).toBe('Задачи');
        expect(storage.provider.ensuredFolders[0]?.subfolderSegments).toEqual(['Telegram']);
        expect(attachmentsRepo.created).toHaveLength(2);
        expect(attachmentsRepo.created[0]).toMatchObject({
          projectId: PROJECT_1,
          taskId,
          inboxItemId: null,
          name: 'reference.png',
          uploadedById: MEMBER_ID,
        });
        expect(attachmentsRepo.created[1]).toMatchObject({
          projectId: PROJECT_1,
          taskId,
          inboxItemId: null,
          provider: StorageProvider.EXTERNAL_LINK,
          name: 'Google Диск',
          webViewLink: driveUrl,
          uploadedById: MEMBER_ID,
        });

        // Прогресс-индикатор и финальная карточка.
        expect(telegram.callbackAnswers).toEqual([
          { id: 'cb-ta-1', text: '⏳ Загружаю файлы в задачу…' },
        ]);
        expect(telegram.editedMessages).toHaveLength(2);
        expect(telegram.editedMessages[1]?.text).toContain('✅ Добавлено в задачу «Монтаж тизера»');
        expect(telegram.editedMessages[1]?.text).toContain('📎 Загружено файлов: 1');
        expect(telegram.editedMessages[1]?.text).toContain('🔗 Прикреплено ссылок: 1');
        expect(telegram.editedMessages[1]?.text).toContain(`/projects/${PROJECT_1}/board`);

        // Опубликовано realtime-событие task.updated в BoardEventBus.
        expect(publishedBoardEvents).toHaveLength(1);
        expect(publishedBoardEvents[0]).toMatchObject({
          type: 'task.updated',
          projectId: PROJECT_1,
          actorId: MEMBER_ID,
          payload: expect.objectContaining({
            id: taskId,
            version: 2,
          }),
        });

        // Проверка защиты от двойного клика (гонка claimDraftById).
        const raceDraftId = await seedDraft({ files: [] });
        const foundRaceDraft = await repo.findDraftById(raceDraftId);
        jest.spyOn(repo, 'findDraftById').mockResolvedValue(foundRaceDraft);
        const appendSpy = jest.spyOn(repo, 'appendDescriptionToTask');

        await Promise.all([
          service.handleUpdate({
            update_id: 231,
            callback_query: {
              id: 'cb-ta-race-1',
              from: { id: HEAD_TG_ID, first_name: 'Аня' },
              message: { message_id: 521, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
              data: `tg:ta:${raceDraftId}:${taskId.slice(0, 8)}`,
            },
          }),
          service.handleUpdate({
            update_id: 232,
            callback_query: {
              id: 'cb-ta-race-2',
              from: { id: HEAD_TG_ID, first_name: 'Аня' },
              message: { message_id: 521, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
              data: `tg:ta:${raceDraftId}:${taskId.slice(0, 8)}`,
            },
          }),
        ]);

        expect(appendSpy).toHaveBeenCalledTimes(1);
        expect(telegram.callbackAnswers.map((a) => a.text)).toContain('Черновик уже обработан');
      });

      it('tg:ta соблюдает ограничение описания 10 000 символов и RBAC для MEMBER', async () => {
        const taskId = makeUuid(66);
        seedTask(taskId, {
          title: 'Большое описание',
          description: 'A'.repeat(9_950),
        });

        const draftId = await seedDraft({
          summary: 'B'.repeat(200),
          rawText: null,
          files: [],
        });

        await service.handleUpdate({
          update_id: 240,
          callback_query: {
            id: 'cb-ta-cap',
            from: { id: HEAD_TG_ID, first_name: 'Аня' },
            message: { message_id: 530, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
            data: `tg:ta:${draftId}:${taskId.slice(0, 8)}`,
          },
        });

        expect(repo.tasks.get(taskId)?.description?.length).toBe(10_000);

        // MEMBER не может дописывать в задачу недоступного PROJECT_2.
        const forbiddenTaskId = makeUuid(67);
        seedTask(forbiddenTaskId, { projectId: PROJECT_2, title: 'Чужая задача' });
        const forbiddenDraft = await seedDraft({ suggestedProjectId: PROJECT_2, files: [] });

        await service.handleUpdate({
          update_id: 241,
          callback_query: {
            id: 'cb-ta-rbac',
            from: { id: MEMBER_TG_ID, first_name: 'Боря' },
            message: { message_id: 531, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
            data: `tg:ta:${forbiddenDraft}:${forbiddenTaskId.slice(0, 8)}`,
          },
        });

        expect(repo.drafts.has(forbiddenDraft)).toBe(true);
        expect(repo.tasks.get(forbiddenTaskId)?.description).toBeNull();
        expect(telegram.callbackAnswers.at(-1)?.text).toContain('нет доступа к выбранному проекту');
      });

      it('tg:tan асинхронно уведомляет участников проекта о дополнении задачи', async () => {
        const taskId = makeUuid(77);
        seedTask(taskId, { title: 'Озвучка финала', stage: Stage.TODO });
        const draftId = await seedDraft({
          rawText: 'Клиент: проверьте https://frame.io/presentations/123',
          sender: 'Клиент Иван',
        });
        telegram.filePayloads.set('tg-file-42', Buffer.from('audio-ref'));

        await service.handleUpdate({
          update_id: 250,
          callback_query: {
            id: 'cb-tan-1',
            from: { id: HEAD_TG_ID, first_name: 'Аня' },
            message: { message_id: 540, chat: { id: GROUP_CHAT_ID, type: 'supergroup' } },
            data: `tg:tan:${draftId}:${taskId.slice(0, 8)}`,
          },
        });

        await new Promise<void>((resolve) => setTimeout(resolve, 10));

        expect(telegram.sentMessages).toHaveLength(1);
        expect(telegram.sentMessages[0]?.chatId).toBe(BigInt(MEMBER_TG_ID));
        expect(telegram.sentMessages[0]?.text).toContain('📎 Дополнение к задаче «Озвучка финала»');
        expect(telegram.sentMessages[0]?.text).toContain('Артленд тизер');
        expect(telegram.sentMessages[0]?.text).toContain('Клиент Иван');
        expect(telegram.sentMessages[0]?.text).toContain('📎 Файлов: 1');
        expect(telegram.sentMessages[0]?.text).toContain('🔗 Ссылок: 1');
        expect(telegram.sentMessages[0]?.text).toContain(`/projects/${PROJECT_1}/board`);
        expect(telegram.editedMessages.at(-1)?.text).toContain('🔔 Уведомлено участников: 1');
      });
    });
  });

  describe('TelegramRepository (Prisma-транзакции и RBAC)', () => {
    it('выполняет deleteStudioChatLink в транзакции с очисткой буфера и черновиков (#34)', async () => {
      const tx = {
        telegramChatLink: {
          findFirst: jest.fn().mockResolvedValue({ id: 'link-1', chatId: BigInt(GROUP_CHAT_ID) }),
          delete: jest.fn().mockResolvedValue(undefined),
        },
        telegramMessageBuffer: {
          deleteMany: jest.fn().mockResolvedValue({ count: 5 }),
        },
        telegramPendingDraft: {
          deleteMany: jest.fn().mockResolvedValue({ count: 2 }),
        },
      };
      const prismaMock = {
        $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
      } as unknown as PrismaService;

      const repository = new TelegramRepository(prismaMock);
      await repository.deleteStudioChatLink(STUDIO_ID, 'link-1');

      expect(tx.telegramChatLink.delete).toHaveBeenCalledWith({ where: { id: 'link-1' } });
      expect(tx.telegramMessageBuffer.deleteMany).toHaveBeenCalledWith({
        where: { chatId: BigInt(GROUP_CHAT_ID) },
      });
      expect(tx.telegramPendingDraft.deleteMany).toHaveBeenCalledWith({
        where: { studioId: STUDIO_ID, chatId: BigInt(GROUP_CHAT_ID) },
      });
    });

    it('запрещает перехват чата другой студией в upsertStudioChatLink и чужого Telegram в linkUserTelegram (#4/#35)', async () => {
      const tx = {
        telegramChatLink: {
          findUnique: jest.fn().mockResolvedValue({ id: 'link-1', studioId: 'other-studio' }),
          update: jest.fn(),
          create: jest.fn(),
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: 'other-user' }),
          update: jest.fn(),
        },
      };
      const prismaMock = {
        $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
      } as unknown as PrismaService;

      const repository = new TelegramRepository(prismaMock);

      await expect(
        repository.upsertStudioChatLink({
          studioId: STUDIO_ID,
          chatId: BigInt(GROUP_CHAT_ID),
          title: 'Чат',
          linkedById: HEAD_ID,
        }),
      ).rejects.toThrow(ConflictException);
      expect(tx.telegramChatLink.update).not.toHaveBeenCalled();

      await expect(
        repository.linkUserTelegram(HEAD_ID, BigInt(HEAD_TG_ID), 'anya'),
      ).rejects.toThrow(ConflictException);
      expect(tx.user.update).not.toHaveBeenCalled();
    });

    it('фильтрует проекты по ProjectMember для MEMBER, ограничивает уведомления take: 50 и атомарно забирает черновик (#37/#42/#80)', async () => {
      const findManyProjects = jest.fn().mockResolvedValue([{ id: PROJECT_1, title: 'Артленд' }]);
      const findManyMembers = jest.fn().mockResolvedValue([]);
      const deleteManyDrafts = jest.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
      const prismaMock = {
        project: { findMany: findManyProjects },
        projectMember: { findMany: findManyMembers },
        telegramPendingDraft: { deleteMany: deleteManyDrafts },
      } as unknown as PrismaService;

      const repository = new TelegramRepository(prismaMock);

      await repository.findAccessibleStudioProjects(STUDIO_ID, MEMBER_ID, StudioRole.MEMBER);
      expect(findManyProjects).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { studioId: STUDIO_ID, members: { some: { userId: MEMBER_ID } } },
        }),
      );

      await repository.findAccessibleStudioProjects(STUDIO_ID, HEAD_ID, StudioRole.HEAD);
      expect(findManyProjects).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: { studioId: STUDIO_ID },
        }),
      );

      await repository.findProjectMembersWithTelegram(PROJECT_1);
      expect(findManyMembers).toHaveBeenCalledWith(expect.objectContaining({ take: 50 }));

      expect(await repository.claimDraftById('draft-1')).toBe(true);
      expect(await repository.claimDraftById('draft-1')).toBe(false);
    });

    it('очищает истёкшие и аннулирует старые коды при createLinkCode и unlinkUserTelegram (#77/#79)', async () => {
      const tx = {
        telegramLinkCode: {
          deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          create: jest.fn().mockResolvedValue({
            id: 'code-1',
            code: 'AABBCCDDEEFF',
            kind: TelegramLinkKind.USER,
            userId: HEAD_ID,
            studioId: null,
            expiresAt: NOW,
            consumedAt: null,
            createdAt: NOW,
          }),
        },
        user: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
      };
      const prismaMock = {
        $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
      } as unknown as PrismaService;

      const repository = new TelegramRepository(prismaMock);

      await repository.createLinkCode({
        kind: TelegramLinkKind.USER,
        userId: HEAD_ID,
        expiresAt: new Date(Date.now() + 60_000),
      });
      expect(tx.telegramLinkCode.deleteMany).toHaveBeenCalledTimes(1);
      expect(tx.telegramLinkCode.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: HEAD_ID,
            kind: TelegramLinkKind.USER,
            studioId: null,
            consumedAt: null,
          },
        }),
      );

      tx.telegramLinkCode.updateMany.mockClear();
      await repository.unlinkUserTelegram(HEAD_ID);
      expect(tx.telegramLinkCode.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: HEAD_ID,
            kind: TelegramLinkKind.USER,
            consumedAt: null,
          },
        }),
      );
    });

    it('сортирует задачи в findProjectTasksForPicker (активные выше DONE), ищет по префиксу и обрезает описание до 10 000 символов в appendDescriptionToTask', async () => {
      const doneNewer = {
        id: 'aaaaaaaa-1111-4111-8111-111111111111',
        projectId: PROJECT_1,
        title: 'Готовая новая',
        stage: Stage.DONE,
        description: null,
        assigneeId: null,
        updatedAt: new Date('2026-12-17T15:00:00.000Z'),
      };
      const activeOlder = {
        id: 'bbbbbbbb-2222-4222-8222-222222222222',
        projectId: PROJECT_1,
        title: 'В работе',
        stage: Stage.IN_PROGRESS,
        description: 'X'.repeat(9_990),
        assigneeId: null,
        updatedAt: new Date('2026-12-16T10:00:00.000Z'),
      };
      const activeNewer = {
        id: 'cccccccc-3333-4333-8333-333333333333',
        projectId: PROJECT_1,
        title: 'На правках',
        stage: Stage.REVISIONS,
        description: null,
        assigneeId: null,
        updatedAt: new Date('2026-12-17T12:00:00.000Z'),
      };

      const findManyTasks = jest
        .fn()
        .mockResolvedValue([doneNewer, activeNewer, activeOlder]);
      const txTaskUpdate = jest.fn().mockImplementation(async ({ data }: { data: { description: string } }) => ({
        ...activeOlder,
        description: data.description,
      }));
      const tx = {
        task: {
          findFirst: jest.fn().mockResolvedValue({
            id: activeOlder.id,
            description: activeOlder.description,
          }),
          update: txTaskUpdate,
        },
      };
      const prismaMock = {
        task: {
          findMany: findManyTasks,
          findFirst: jest.fn().mockResolvedValue(activeNewer),
        },
        $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
      } as unknown as PrismaService;

      const repository = new TelegramRepository(prismaMock);

      const pickerList = await repository.findProjectTasksForPicker(PROJECT_1);
      expect(pickerList.map((t) => t.id)).toEqual([
        activeNewer.id,
        activeOlder.id,
        doneNewer.id,
      ]);

      const foundByPrefix = await repository.findProjectTaskByIdOrPrefix(PROJECT_1, 'BBBBBBBB');
      expect(foundByPrefix?.id).toBe(activeOlder.id);

      const foundByExact = await repository.findProjectTaskByIdOrPrefix(PROJECT_1, activeNewer.id);
      expect(foundByExact?.id).toBe(activeNewer.id);

      const invalidPrefix = await repository.findProjectTaskByIdOrPrefix(PROJECT_1, 'not-hex!');
      expect(invalidPrefix).toBeNull();

      const appended = await repository.appendDescriptionToTask(
        PROJECT_1,
        activeOlder.id,
        'Y'.repeat(50),
      );
      expect(appended?.description?.length).toBe(10_000);
      expect(txTaskUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: activeOlder.id },
          data: expect.objectContaining({
            version: { increment: 1 },
          }),
        }),
      );
    });
  });

  describe('long polling lifecycle', () => {
    it('запускает polling при pollingEnabled = true и детерминированно останавливает в onModuleDestroy()', async () => {
      const cfg = makeConfig({
        telegram: {
          botToken: '123456:TEST_TOKEN',
          botUsername: 'hlopushka_bot',
          webhookSecret: WEBHOOK_SECRET,
          apiBaseUrl: 'https://api.telegram.org',
          pollingEnabled: true,
        },
      });
      const pollingService = createService(cfg);

      pollingService.onModuleInit();
      await Promise.resolve();

      expect(telegram.pollingSignals).toHaveLength(1);
      expect(telegram.pollingSignals[0]?.aborted).toBe(false);

      pollingService.onModuleDestroy();
      expect(telegram.pollingSignals[0]?.aborted).toBe(true);
    });
  });
});
