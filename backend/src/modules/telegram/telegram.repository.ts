import { randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma, TelegramLinkKind } from '@prisma/client';

import { Priority, Stage, StudioRole, TaskDto, TaskType } from '@hlopushka/shared';

import { ConflictException, ErrorCodes, NotFoundException } from '@/core/exceptions';
import { isTaskOverdue } from '@/core/iterators';

import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { ITelegramStoredFileDescriptor } from '@/infrastructure/telegram/telegram-client.interface';

const MAX_BUFFERED_MESSAGES_PER_CHAT = 50;
const MAX_NOTIFICATION_RECIPIENTS = 50;
const MAX_PICKER_TASKS_LIMIT = 40;
const DEFAULT_MAX_TASK_DESCRIPTION_LENGTH = 10_000;
const LINK_CODE_RANDOM_BYTES = 6;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TASK_ID_PREFIX_PATTERN = /^[0-9a-f-]+$/i;

const CHAT_LINK_INCLUDE = {
  linkedBy: { select: { id: true, name: true } },
  studio: { select: { name: true } },
} as const;

const TASK_SUMMARY_SELECT = {
  id: true,
  projectId: true,
  title: true,
  stage: true,
  description: true,
  assigneeId: true,
  updatedAt: true,
} as const;

const TASK_WITH_ASSIGNEE_INCLUDE = {
  assignee: { select: { id: true, name: true } },
} as const;

type ChatLinkRow = Prisma.TelegramChatLinkGetPayload<{ include: typeof CHAT_LINK_INCLUDE }>;
type TaskSummaryRow = Prisma.TaskGetPayload<{ select: typeof TASK_SUMMARY_SELECT }>;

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

/** Краткая информация о задаче проекта для выбора и дополнения из Telegram-бота. */
export interface IProjectTaskSummary {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly stage: Stage;
  readonly description: string | null;
  readonly assigneeId: string | null;
  readonly updatedAt: Date;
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
   * Привязывает Telegram-аккаунт к пользователю.
   * Если `telegramUserId` уже привязан к другому профилю, бросает `ConflictException`
   * и не отвязывает прежний аккаунт.
   */
  public async linkUserTelegram(
    userId: string,
    telegramUserId: bigint,
    username: string | null,
  ): Promise<IUserTelegramProfile> {
    const normalizedUsername = username?.trim().replace(/^@/, '').slice(0, 100) || null;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existingOwner = await tx.user.findUnique({
          where: { telegramUserId },
          select: { id: true },
        });
        if (existingOwner && existingOwner.id !== userId) {
          throw new ConflictException(
            'Этот Telegram-аккаунт уже привязан к другому профилю Хлопушки. Сначала отвяжите его в настройках старого аккаунта.',
            telegramUserId.toString(),
            ErrorCodes.MEMBER_ALREADY_EXISTS,
          );
        }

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
    } catch (error: unknown) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException(
          'Этот Telegram-аккаунт уже привязан к другому профилю Хлопушки. Сначала отвяжите его в настройках старого аккаунта.',
          telegramUserId.toString(),
          ErrorCodes.MEMBER_ALREADY_EXISTS,
        );
      }
      throw error;
    }
  }

  /** Отвязывает Telegram-аккаунт от пользователя и аннулирует его неиспользованные `USER`-коды. */
  public async unlinkUserTelegram(userId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const result = await tx.user.updateMany({
        where: { id: userId },
        data: { telegramUserId: null, telegramUsername: null },
      });
      if (result.count === 0) {
        throw new NotFoundException('Пользователь не найден', userId, ErrorCodes.USER_NOT_FOUND);
      }

      await tx.telegramLinkCode.updateMany({
        where: {
          userId,
          kind: TelegramLinkKind.USER,
          consumedAt: null,
        },
        data: { consumedAt: new Date() },
      });
    });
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

  /**
   * Создаёт одноразовый криптостойкий 12-символьный код привязки (hex, верхний регистр),
   * очищая истёкшие коды и аннулируя прежние неиспользованные коды для `(userId, kind, studioId)`.
   */
  public async createLinkCode(
    input: ICreateTelegramLinkCodeInput,
  ): Promise<ITelegramLinkCodeRecord> {
    const code = randomBytes(LINK_CODE_RANDOM_BYTES).toString('hex').toUpperCase();
    const studioId = input.studioId ?? null;

    return this.prisma.$transaction(async (tx) => {
      const now = new Date();

      await tx.telegramLinkCode.deleteMany({
        where: { expiresAt: { lte: now } },
      });

      await tx.telegramLinkCode.updateMany({
        where: {
          userId: input.userId,
          kind: input.kind,
          studioId,
          consumedAt: null,
        },
        data: { consumedAt: now },
      });

      return tx.telegramLinkCode.create({
        data: {
          code,
          kind: input.kind,
          userId: input.userId,
          studioId,
          expiresAt: input.expiresAt,
        },
      });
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

  /**
   * Создаёт или обновляет привязку группового Telegram-чата в пределах той же студии.
   * При попытке перехватить чат другой студии бросает `ConflictException`.
   */
  public async upsertStudioChatLink(
    input: IUpsertStudioChatLinkInput,
  ): Promise<ITelegramChatLinkRecord> {
    const normalizedTitle = input.title.trim().slice(0, 255) || `Чат ${input.chatId.toString()}`;
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.telegramChatLink.findUnique({
          where: { chatId: input.chatId },
          select: { id: true, studioId: true },
        });

        if (existing && existing.studioId !== input.studioId) {
          throw new ConflictException(
            'Этот чат уже привязан к другой студии. Сначала отвяжите его в настройках прежней студии.',
            input.chatId.toString(),
            ErrorCodes.STUDIO_ACCESS_DENIED,
          );
        }

        if (existing) {
          return tx.telegramChatLink.update({
            where: { id: existing.id },
            data: {
              title: normalizedTitle,
              linkedById: input.linkedById,
            },
            include: CHAT_LINK_INCLUDE,
          });
        }

        return tx.telegramChatLink.create({
          data: {
            studioId: input.studioId,
            chatId: input.chatId,
            title: normalizedTitle,
            linkedById: input.linkedById,
          },
          include: CHAT_LINK_INCLUDE,
        });
      });

      return this.toChatLinkRecord(row);
    } catch (error: unknown) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException(
          'Этот чат уже привязан к другой студии. Сначала отвяжите его в настройках прежней студии.',
          input.chatId.toString(),
          ErrorCodes.STUDIO_ACCESS_DENIED,
        );
      }
      throw error;
    }
  }

  /**
   * Отвязывает групповой Telegram-чат от студии, атомарно очищая буфер сообщений
   * и незавершённые черновики этого чата; бросает `TELEGRAM_CHAT_NOT_FOUND`, если его нет.
   */
  public async deleteStudioChatLink(studioId: string, chatLinkId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.telegramChatLink.findFirst({
        where: { id: chatLinkId, studioId },
        select: { id: true, chatId: true },
      });
      if (!existing) {
        throw new NotFoundException(
          'Привязанный чат Telegram не найден',
          chatLinkId,
          ErrorCodes.TELEGRAM_CHAT_NOT_FOUND,
        );
      }

      await tx.telegramChatLink.delete({ where: { id: existing.id } });
      await tx.telegramMessageBuffer.deleteMany({
        where: { chatId: existing.chatId },
      });
      await tx.telegramPendingDraft.deleteMany({
        where: { studioId, chatId: existing.chatId },
      });
    });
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

  /**
   * Возвращает проекты студии с учётом RBAC:
   * для `HEAD` — все проекты студии, для остальных — только проекты с членством `ProjectMember`.
   */
  public async findAccessibleStudioProjects(
    studioId: string,
    userId: string,
    role: StudioRole,
  ): Promise<IStudioProjectSummary[]> {
    return this.prisma.project.findMany({
      where:
        role === StudioRole.HEAD
          ? { studioId }
          : {
              studioId,
              members: { some: { userId } },
            },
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

  /** Возвращает до 50 участников проекта с их настройками Telegram-уведомлений. */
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
      take: MAX_NOTIFICATION_RECIPIENTS,
    });

    return rows.map((row) => ({
      userId: row.user.id,
      name: row.user.name,
      telegramUserId: row.user.telegramUserId,
      notificationsEnabled: row.user.telegramNotificationsEnabled,
    }));
  }

  /**
   * Возвращает до `limit` задач проекта для выбора в Telegram:
   * сначала активные этапы (`TODO`, `IN_PROGRESS`, `REVISIONS`), затем `DONE`,
   * внутри каждой группы — по `updatedAt` от новых к старым.
   */
  public async findProjectTasksForPicker(
    projectId: string,
    limit: number = MAX_PICKER_TASKS_LIMIT,
  ): Promise<IProjectTaskSummary[]> {
    const safeLimit = Math.max(1, Math.trunc(limit));
    const rows = await this.prisma.task.findMany({
      where: { projectId },
      select: TASK_SUMMARY_SELECT,
      orderBy: [{ updatedAt: 'desc' }],
      take: safeLimit,
    });

    return rows
      .map((row) => this.toTaskSummary(row))
      .sort((a, b) => {
        const aDone = a.stage === Stage.DONE ? 1 : 0;
        const bDone = b.stage === Stage.DONE ? 1 : 0;
        if (aDone !== bDone) return aDone - bDone;
        return b.updatedAt.getTime() - a.updatedAt.getTime();
      });
  }

  /**
   * Безопасно ищет задачу строго внутри `projectId` по полному UUID
   * или по короткому префиксу идентификатора (например, 8 символов из `callback_data`).
   */
  public async findProjectTaskByIdOrPrefix(
    projectId: string,
    idOrPrefix: string,
  ): Promise<IProjectTaskSummary | null> {
    const normalized = idOrPrefix.trim().toLowerCase();
    if (normalized.length === 0 || !TASK_ID_PREFIX_PATTERN.test(normalized)) {
      return null;
    }

    if (UUID_PATTERN.test(normalized)) {
      const exact = await this.prisma.task.findFirst({
        where: { id: normalized, projectId },
        select: TASK_SUMMARY_SELECT,
      });
      return exact ? this.toTaskSummary(exact) : null;
    }

    const rows = await this.prisma.task.findMany({
      where: { projectId },
      select: TASK_SUMMARY_SELECT,
      orderBy: [{ updatedAt: 'desc' }],
    });

    const matched =
      rows.find((row) => row.id.toLowerCase() === normalized) ??
      rows.find((row) => row.id.toLowerCase().startsWith(normalized));

    return matched ? this.toTaskSummary(matched) : null;
  }

  /**
   * Атомарно (в транзакции) дописывает текстовый блок в описание задачи строго внутри `projectId`
   * с ограничением длины `maxLength` и увеличением версии карточки.
   */
  public async appendDescriptionToTask(
    projectId: string,
    taskId: string,
    appendedBlock: string,
    maxLength: number = DEFAULT_MAX_TASK_DESCRIPTION_LENGTH,
  ): Promise<IProjectTaskSummary | null> {
    const block = appendedBlock.trim();
    const safeMaxLength = Math.max(1, Math.trunc(maxLength));

    return this.prisma.$transaction(async (tx) => {
      const current = await tx.task.findFirst({
        where: { id: taskId, projectId },
        select: { id: true, description: true },
      });
      if (!current) return null;

      const existing = current.description?.trim() ?? '';
      const combined =
        existing.length > 0
          ? block.length > 0
            ? `${existing}\n\n${block}`
            : existing
          : block;
      const nextDescription =
        combined.length > safeMaxLength ? combined.slice(0, safeMaxLength) : combined;

      const updated = await tx.task.update({
        where: { id: current.id },
        data: {
          description: nextDescription,
          version: { increment: 1 },
        },
        select: TASK_SUMMARY_SELECT,
      });

      return this.toTaskSummary(updated);
    });
  }

  /** Загружает полную карточку задачи в формате `TaskDto` для публикации события `task.updated`. */
  public async findProjectTaskDto(projectId: string, taskId: string): Promise<TaskDto | null> {
    const row = await this.prisma.task.findFirst({
      where: { id: taskId, projectId },
      include: TASK_WITH_ASSIGNEE_INCLUDE,
    });
    if (!row) return null;

    const stage = row.stage as Stage;
    const type = row.type as TaskType;
    const now = new Date();

    return {
      id: row.id,
      title: row.title,
      description: row.description,
      type,
      stage,
      priority: row.priority as Priority,
      rank: row.rank,
      assignee: row.assignee ? { id: row.assignee.id, name: row.assignee.name } : null,
      authorId: row.authorId,
      deadline: row.deadline?.toISOString() ?? null,
      isOverdue: isTaskOverdue({ stage, deadline: row.deadline }, now),
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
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

  /**
   * Атомарно забирает (удаляет) черновик перед коммитом, исключая повторную обработку
   * при дублирующемся нажатии inline-кнопки. Возвращает `true`, если черновик успешно забран.
   */
  public async claimDraftById(draftId: string): Promise<boolean> {
    const result = await this.prisma.telegramPendingDraft.deleteMany({
      where: { id: draftId },
    });
    return result.count === 1;
  }

  /** Удаляет черновик по идентификатору (идемпотентно). */
  public async deleteDraft(draftId: string): Promise<void> {
    await this.prisma.telegramPendingDraft.deleteMany({
      where: { id: draftId },
    });
  }

  private toTaskSummary(row: TaskSummaryRow): IProjectTaskSummary {
    return {
      id: row.id,
      projectId: row.projectId,
      title: row.title,
      stage: row.stage as Stage,
      description: row.description,
      assigneeId: row.assigneeId,
      updatedAt: row.updatedAt,
    };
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
