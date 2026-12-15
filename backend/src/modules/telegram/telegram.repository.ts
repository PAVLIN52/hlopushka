import { randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma, TelegramLinkKind } from '@prisma/client';

import { StudioRole, TaskType } from '@hlopushka/shared';

import { ErrorCodes, NotFoundException } from '@/core/exceptions';

import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { ITelegramStoredFileDescriptor } from '@/infrastructure/telegram/telegram-client.interface';

const MAX_BUFFERED_MESSAGES_PER_CHAT = 50;
const LINK_CODE_RANDOM_BYTES = 6;

const CHAT_LINK_INCLUDE = {
  linkedBy: { select: { id: true, name: true } },
  studio: { select: { name: true } },
} as const;

type ChatLinkRow = Prisma.TelegramChatLinkGetPayload<{ include: typeof CHAT_LINK_INCLUDE }>;

/** Профиль пользователя с данными привязки Telegram и настройкой уведомлений. */
export interface IUserTelegramProfile {
  readonly id: string;
  readonly name: string;
  readonly telegramUserId: bigint | null;
  readonly telegramUsername: string | null;
  readonly telegramNotificationsEnabled: boolean;
}

/** Одноразовый код привязки личного аккаунта или группового чата студии. */
export interface ITelegramLinkCodeRecord {
  readonly id: string;
  readonly code: string;
  readonly kind: TelegramLinkKind;
  readonly userId: string;
  readonly studioId: string | null;
  readonly expiresAt: Date;
  readonly consumedAt: Date | null;
  readonly createdAt: Date;
}

/** Данные для создания одноразового кода привязки Telegram. */
export interface ICreateTelegramLinkCodeInput {
  readonly kind: TelegramLinkKind;
  readonly userId: string;
  readonly studioId?: string | null;
  readonly expiresAt: Date;
}

/** Запись о привязанном групповом Telegram-чате студии. */
export interface ITelegramChatLinkRecord {
  readonly id: string;
  readonly studioId: string;
  readonly studioName: string;
  readonly chatId: bigint;
  readonly title: string;
  readonly linkedBy: { readonly id: string; readonly name: string };
  readonly createdAt: Date;
}

/** Данные для привязки или обновления группового чата студии. */
export interface IUpsertStudioChatLinkInput {
  readonly studioId: string;
  readonly chatId: bigint;
  readonly title: string;
  readonly linkedById: string;
}

/** Краткая информация о студии и роли пользователя в ней. */
export interface IUserStudioSummary {
  readonly id: string;
  readonly name: string;
  readonly role: StudioRole;
}

/** Краткая информация о проекте студии. */
export interface IStudioProjectSummary {
  readonly id: string;
  readonly title: string;
}

/** Контекст проекта и его студии для загрузки файлов в облачное хранилище. */
export interface IStudioProjectWithStudio {
  readonly id: string;
  readonly title: string;
  readonly studioId: string;
  readonly studioName: string;
}

/** Информация об участнике проекта для отправки Telegram-уведомлений. */
export interface IProjectMemberTelegramInfo {
  readonly userId: string;
  readonly name: string;
  readonly telegramUserId: bigint | null;
  readonly notificationsEnabled: boolean;
}

/** Сообщение из кольцевого буфера группового чата Telegram. */
export interface ITelegramBufferedMessageRecord {
  readonly id: string;
  readonly chatId: bigint;
  readonly messageId: number;
  readonly senderName: string;
  readonly senderTelegramId: bigint | null;
  readonly text: string;
  readonly attachments: readonly ITelegramStoredFileDescriptor[];
  readonly sentAt: Date;
  readonly expiresAt: Date;
}

/** Данные для добавления сообщения в кольцевой буфер группового чата. */
export interface IAppendBufferedMessageInput {
  readonly chatId: bigint;
  readonly messageId: number;
  readonly senderName: string;
  readonly senderTelegramId: bigint | null;
  readonly text: string;
  readonly attachments: readonly ITelegramStoredFileDescriptor[];
  readonly sentAt: Date;
  readonly expiresAt: Date;
}

/** Черновик разобранного ИИ материала до подтверждения inline-кнопкой в Telegram. */
export interface ITelegramPendingDraftRecord {
  readonly id: string;
  readonly studioId: string;
  readonly chatId: bigint;
  readonly replyMessageId: number | null;
  readonly createdByUserId: string;
  readonly suggestedProjectId: string | null;
  readonly title: string;
  readonly summary: string | null;
  readonly rawText: string | null;
  readonly sender: string | null;
  readonly suggestedTaskType: TaskType;
  readonly suggestedDeadline: Date | null;
  readonly files: readonly ITelegramStoredFileDescriptor[];
  readonly expiresAt: Date;
  readonly createdAt: Date;
}

/** Данные для создания черновика разобранного материала в Telegram. */
export interface ICreateTelegramDraftInput {
  readonly studioId: string;
  readonly chatId: bigint;
  readonly replyMessageId: number | null;
  readonly createdByUserId: string;
  readonly suggestedProjectId: string | null;
  readonly title: string;
  readonly summary: string | null;
  readonly rawText: string | null;
  readonly sender: string | null;
  readonly suggestedTaskType: TaskType;
  readonly suggestedDeadline: Date | null;
  readonly files: readonly ITelegramStoredFileDescriptor[];
  readonly expiresAt: Date;
}

/** Безопасно разбирает массив описаний файлов Telegram из JSON-колонки БД. */
function parseStoredFiles(json: Prisma.JsonValue | null): ITelegramStoredFileDescriptor[] {
  if (!Array.isArray(json)) return [];

  const result: ITelegramStoredFileDescriptor[] = [];
  for (const item of json) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const candidate = item as Record<string, unknown>;
    if (
      typeof candidate.fileId === 'string' &&
      typeof candidate.fileName === 'string' &&
      typeof candidate.mimeType === 'string' &&
      typeof candidate.fileSize === 'number'
    ) {
      result.push({
        fileId: candidate.fileId,
        fileName: candidate.fileName,
        mimeType: candidate.mimeType,
        fileSize: candidate.fileSize,
      });
    }
  }
  return result;
}

/** Сериализует список описаний файлов Telegram для записи в JSON-колонку Prisma. */
function serializeStoredFiles(
  files: readonly ITelegramStoredFileDescriptor[],
): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  if (files.length === 0) return Prisma.JsonNull;
  return files.map((file) => ({
    fileId: file.fileId,
    fileName: file.fileName,
    mimeType: file.mimeType,
    fileSize: file.fileSize,
  })) as unknown as Prisma.InputJsonValue;
}

/**
 * Доступ к таблицам интеграции Telegram: привязка пользователей и групповых чатов,
 * одноразовые коды, кольцевой буфер сообщений (50 на чат) и черновики карточек.
 */
@Injectable()
export class TelegramRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Возвращает Telegram-статус пользователя по его `userId`. */
  public async findUserTelegram(userId: string): Promise<IUserTelegramProfile | null> {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        telegramUserId: true,
        telegramUsername: true,
        telegramNotificationsEnabled: true,
      },
    });
  }

  /** Находит пользователя «Хлопушки» по привязанному `telegramUserId`. */
  public async findUserByTelegramId(telegramUserId: bigint): Promise<IUserTelegramProfile | null> {
    return this.prisma.user.findUnique({
      where: { telegramUserId },
      select: {
        id: true,
        name: true,
        telegramUserId: true,
        telegramUsername: true,
        telegramNotificationsEnabled: true,
      },
    });
  }

  /**
   * Привязывает Telegram-аккаунт к пользователю, предварительно освобождая этот
   * `telegramUserId` у прежней учётной записи при перепривязке.
   */
  public async linkUserTelegram(
    userId: string,
    telegramUserId: bigint,
    username: string | null,
  ): Promise<IUserTelegramProfile> {
    const normalizedUsername = username?.trim().replace(/^@/, '').slice(0, 100) || null;
    return this.prisma.$transaction(async (tx) => {
      await tx.user.updateMany({
        where: { telegramUserId, id: { not: userId } },
        data: { telegramUserId: null, telegramUsername: null },
      });

      return tx.user.update({
        where: { id: userId },
        data: {
          telegramUserId,
          telegramUsername: normalizedUsername,
        },
        select: {
          id: true,
          name: true,
          telegramUserId: true,
          telegramUsername: true,
          telegramNotificationsEnabled: true,
        },
      });
    });
  }

  /** Отвязывает Telegram-аккаунт от пользователя. */
  public async unlinkUserTelegram(userId: string): Promise<void> {
    const result = await this.prisma.user.updateMany({
      where: { id: userId },
      data: { telegramUserId: null, telegramUsername: null },
    });
    if (result.count === 0) {
      throw new NotFoundException('Пользователь не найден', userId, ErrorCodes.USER_NOT_FOUND);
    }
  }

  /** Переключает флаг Telegram-уведомлений в профиле пользователя. */
  public async setUserNotifications(
    userId: string,
    enabled: boolean,
  ): Promise<IUserTelegramProfile> {
    try {
      return await this.prisma.user.update({
        where: { id: userId },
        data: { telegramNotificationsEnabled: enabled },
        select: {
          id: true,
          name: true,
          telegramUserId: true,
          telegramUsername: true,
          telegramNotificationsEnabled: true,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new NotFoundException('Пользователь не найден', userId, ErrorCodes.USER_NOT_FOUND);
      }
      throw error;
    }
  }

  /** Создаёт одноразовый криптостойкий 12-символьный код привязки (hex, верхний регистр). */
  public async createLinkCode(
    input: ICreateTelegramLinkCodeInput,
  ): Promise<ITelegramLinkCodeRecord> {
    const code = randomBytes(LINK_CODE_RANDOM_BYTES).toString('hex').toUpperCase();
    return this.prisma.telegramLinkCode.create({
      data: {
        code,
        kind: input.kind,
        userId: input.userId,
        studioId: input.studioId ?? null,
        expiresAt: input.expiresAt,
      },
    });
  }

  /** Проверяет наличие действующего неиспользованного кода без его погашения. */
  public async findValidLinkCode(
    code: string,
    kind: TelegramLinkKind,
  ): Promise<ITelegramLinkCodeRecord | null> {
    const normalized = code.trim().toUpperCase();
    if (normalized.length === 0) return null;

    const now = new Date();
    const row = await this.prisma.telegramLinkCode.findUnique({
      where: { code: normalized },
    });
    if (!row || row.kind !== kind || row.consumedAt !== null || row.expiresAt <= now) {
      return null;
    }
    return row;
  }

  /**
   * Атомарно проверяет и погашает одноразовый код привязки.
   * Возвращает запись кода или `null`, если код не существует, истёк или уже использован.
   */
  public async consumeValidLinkCode(
    code: string,
    kind: TelegramLinkKind,
  ): Promise<ITelegramLinkCodeRecord | null> {
    const normalized = code.trim().toUpperCase();
    if (normalized.length === 0) return null;

    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const row = await tx.telegramLinkCode.findUnique({
        where: { code: normalized },
      });
      if (!row || row.kind !== kind || row.consumedAt !== null || row.expiresAt <= now) {
        return null;
      }

      const updated = await tx.telegramLinkCode.updateMany({
        where: {
          id: row.id,
          consumedAt: null,
          expiresAt: { gt: now },
        },
        data: { consumedAt: now },
      });

      if (updated.count === 0) return null;

      return {
        ...row,
        consumedAt: now,
      };
    });
  }

  /** Возвращает привязанные к студии групповые Telegram-чаты. */
  public async findStudioChats(studioId: string): Promise<ITelegramChatLinkRecord[]> {
    const rows = await this.prisma.telegramChatLink.findMany({
      where: { studioId },
      include: CHAT_LINK_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row) => this.toChatLinkRecord(row));
  }

  /** Находит привязку группового чата по его Telegram `chatId`. */
  public async findChatByTelegramChatId(chatId: bigint): Promise<ITelegramChatLinkRecord | null> {
    const row = await this.prisma.telegramChatLink.findUnique({
      where: { chatId },
      include: CHAT_LINK_INCLUDE,
    });
    return row ? this.toChatLinkRecord(row) : null;
  }

  /** Создаёт или обновляет привязку группового Telegram-чата к студии. */
  public async upsertStudioChatLink(
    input: IUpsertStudioChatLinkInput,
  ): Promise<ITelegramChatLinkRecord> {
    const normalizedTitle = input.title.trim().slice(0, 255) || `Чат ${input.chatId.toString()}`;
    const row = await this.prisma.telegramChatLink.upsert({
      where: { chatId: input.chatId },
      create: {
        studioId: input.studioId,
        chatId: input.chatId,
        title: normalizedTitle,
        linkedById: input.linkedById,
      },
      update: {
        studioId: input.studioId,
        title: normalizedTitle,
        linkedById: input.linkedById,
      },
      include: CHAT_LINK_INCLUDE,
    });
    return this.toChatLinkRecord(row);
  }

  /** Отвязывает групповой Telegram-чат от студии; бросает `TELEGRAM_CHAT_NOT_FOUND`, если его нет. */
  public async deleteStudioChatLink(studioId: string, chatLinkId: string): Promise<void> {
    const existing = await this.prisma.telegramChatLink.findFirst({
      where: { id: chatLinkId, studioId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException(
        'Привязанный чат Telegram не найден',
        chatLinkId,
        ErrorCodes.TELEGRAM_CHAT_NOT_FOUND,
      );
    }

    await this.prisma.telegramChatLink.delete({ where: { id: existing.id } });
  }

  /** Возвращает роль пользователя в указанной студии или `null`, если он не сотрудник. */
  public async findUserStudioRole(studioId: string, userId: string): Promise<StudioRole | null> {
    const row = await this.prisma.studioMember.findUnique({
      where: { studioId_userId: { studioId, userId } },
      select: { role: true },
    });
    return row ? (row.role as StudioRole) : null;
  }

  /** Возвращает список студий, в которых состоит пользователь. */
  public async findUserStudios(userId: string): Promise<IUserStudioSummary[]> {
    const rows = await this.prisma.studioMember.findMany({
      where: { userId },
      select: {
        role: true,
        studio: { select: { id: true, name: true } },
      },
      orderBy: { joinedAt: 'asc' },
    });
    return rows.map((row) => ({
      id: row.studio.id,
      name: row.studio.name,
      role: row.role as StudioRole,
    }));
  }

  /** Возвращает список активных проектов студии для сопоставления ИИ и выбора кнопкой. */
  public async findStudioProjects(studioId: string): Promise<IStudioProjectSummary[]> {
    return this.prisma.project.findMany({
      where: { studioId },
      select: { id: true, title: true },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    });
  }

  /** Возвращает проект и имя его студии строго внутри указанной студии. */
  public async findStudioProjectWithStudio(
    studioId: string,
    projectId: string,
  ): Promise<IStudioProjectWithStudio | null> {
    const row = await this.prisma.project.findFirst({
      where: { id: projectId, studioId },
      select: {
        id: true,
        title: true,
        studioId: true,
        studio: { select: { name: true } },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      title: row.title,
      studioId: row.studioId,
      studioName: row.studio.name,
    };
  }

  /** Возвращает участников проекта с их настройками Telegram-уведомлений. */
  public async findProjectMembersWithTelegram(
    projectId: string,
  ): Promise<IProjectMemberTelegramInfo[]> {
    const rows = await this.prisma.projectMember.findMany({
      where: { projectId },
      select: {
        user: {
          select: {
            id: true,
            name: true,
            telegramUserId: true,
            telegramNotificationsEnabled: true,
          },
        },
      },
      orderBy: { joinedAt: 'asc' },
    });

    return rows.map((row) => ({
      userId: row.user.id,
      name: row.user.name,
      telegramUserId: row.user.telegramUserId,
      notificationsEnabled: row.user.telegramNotificationsEnabled,
    }));
  }

  /**
   * Сохраняет сообщение в кольцевой буфер чата, удаляя просроченные записи
   * и оставляя не более 50 последних сообщений на чат.
   */
  public async appendBufferedMessage(input: IAppendBufferedMessageInput): Promise<void> {
    const now = new Date();
    const attachmentsJson = serializeStoredFiles(input.attachments);
    const senderName = input.senderName.trim().slice(0, 200) || 'Участник';

    await this.prisma.$transaction(async (tx) => {
      await tx.telegramMessageBuffer.upsert({
        where: {
          chatId_messageId: {
            chatId: input.chatId,
            messageId: input.messageId,
          },
        },
        create: {
          chatId: input.chatId,
          messageId: input.messageId,
          senderName,
          senderTelegramId: input.senderTelegramId,
          text: input.text,
          attachmentsJson,
          sentAt: input.sentAt,
          expiresAt: input.expiresAt,
        },
        update: {
          senderName,
          senderTelegramId: input.senderTelegramId,
          text: input.text,
          attachmentsJson,
          sentAt: input.sentAt,
          expiresAt: input.expiresAt,
        },
      });

      await tx.telegramMessageBuffer.deleteMany({
        where: {
          chatId: input.chatId,
          expiresAt: { lte: now },
        },
      });

      const overflow = await tx.telegramMessageBuffer.findMany({
        where: { chatId: input.chatId },
        orderBy: [{ sentAt: 'desc' }, { messageId: 'desc' }],
        skip: MAX_BUFFERED_MESSAGES_PER_CHAT,
        select: { id: true },
      });

      if (overflow.length > 0) {
        await tx.telegramMessageBuffer.deleteMany({
          where: { id: { in: overflow.map((row) => row.id) } },
        });
      }
    });
  }

  /** Возвращает последние `limit` неистёкших сообщений чата в хронологическом порядке. */
  public async getRecentBufferedMessages(
    chatId: bigint,
    limit: number,
  ): Promise<ITelegramBufferedMessageRecord[]> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), MAX_BUFFERED_MESSAGES_PER_CHAT);
    const now = new Date();

    const rows = await this.prisma.telegramMessageBuffer.findMany({
      where: {
        chatId,
        expiresAt: { gt: now },
      },
      orderBy: [{ sentAt: 'desc' }, { messageId: 'desc' }],
      take: safeLimit,
    });

    return rows.reverse().map((row) => ({
      id: row.id,
      chatId: row.chatId,
      messageId: row.messageId,
      senderName: row.senderName,
      senderTelegramId: row.senderTelegramId,
      text: row.text,
      attachments: parseStoredFiles(row.attachmentsJson),
      sentAt: row.sentAt,
      expiresAt: row.expiresAt,
    }));
  }

  /** Сохраняет черновик разобранного ИИ материала (TTL 24 ч). */
  public async createDraft(
    input: ICreateTelegramDraftInput,
  ): Promise<ITelegramPendingDraftRecord> {
    const row = await this.prisma.telegramPendingDraft.create({
      data: {
        studioId: input.studioId,
        chatId: input.chatId,
        replyMessageId: input.replyMessageId,
        createdByUserId: input.createdByUserId,
        suggestedProjectId: input.suggestedProjectId,
        title: input.title.trim().slice(0, 200) || 'Материал из Telegram',
        summary: input.summary,
        rawText: input.rawText,
        sender: input.sender ? input.sender.slice(0, 200) : null,
        suggestedTaskType: input.suggestedTaskType,
        suggestedDeadline: input.suggestedDeadline,
        filesJson: serializeStoredFiles(input.files),
        expiresAt: input.expiresAt,
      },
    });
    return this.toDraftRecord(row);
  }

  /** Ищет действующий черновик по идентификатору; возвращает `null`, если не найден или истёк. */
  public async findDraftById(draftId: string): Promise<ITelegramPendingDraftRecord | null> {
    const row = await this.prisma.telegramPendingDraft.findUnique({
      where: { id: draftId },
    });
    if (!row || row.expiresAt <= new Date()) return null;
    return this.toDraftRecord(row);
  }

  /** Обновляет выбранный проект в черновике. */
  public async updateDraftProject(
    draftId: string,
    projectId: string,
  ): Promise<ITelegramPendingDraftRecord | null> {
    try {
      const row = await this.prisma.telegramPendingDraft.update({
        where: { id: draftId },
        data: { suggestedProjectId: projectId },
      });
      return this.toDraftRecord(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        return null;
      }
      throw error;
    }
  }

  /** Удаляет черновик по идентификатору (идемпотентно). */
  public async deleteDraft(draftId: string): Promise<void> {
    await this.prisma.telegramPendingDraft.deleteMany({
      where: { id: draftId },
    });
  }

  private toChatLinkRecord(row: ChatLinkRow): ITelegramChatLinkRecord {
    return {
      id: row.id,
      studioId: row.studioId,
      studioName: row.studio.name,
      chatId: row.chatId,
      title: row.title,
      linkedBy: { id: row.linkedBy.id, name: row.linkedBy.name },
      createdAt: row.createdAt,
    };
  }

  private toDraftRecord(
    row: Prisma.TelegramPendingDraftGetPayload<Record<string, never>>,
  ): ITelegramPendingDraftRecord {
    return {
      id: row.id,
      studioId: row.studioId,
      chatId: row.chatId,
      replyMessageId: row.replyMessageId,
      createdByUserId: row.createdByUserId,
      suggestedProjectId: row.suggestedProjectId,
      title: row.title,
      summary: row.summary,
      rawText: row.rawText,
      sender: row.sender,
      suggestedTaskType: row.suggestedTaskType as TaskType,
      suggestedDeadline: row.suggestedDeadline,
      files: parseStoredFiles(row.filesJson),
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
    };
  }
}
