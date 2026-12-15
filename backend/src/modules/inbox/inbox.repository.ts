import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { InboxItemDto, InboxSource, InboxStatus, StorageProvider } from '@hlopushka/shared';

import { IRepository } from '@/core/collections';
import { ErrorCodes, NotFoundException } from '@/core/exceptions';

import { PrismaService } from '@/infrastructure/prisma/prisma.service';

const INBOX_ITEM_INCLUDE = {
  createdBy: { select: { id: true, name: true } },
  attachments: {
    include: { uploadedBy: { select: { id: true, name: true } } },
    orderBy: { createdAt: 'asc' as const },
  },
} as const;

type InboxItemRow = Prisma.InboxItemGetPayload<{ include: typeof INBOX_ITEM_INCLUDE }>;

/** Вложение, связанное с материалом «Пачки» (в доменной модели хранит `bigint`). */
export interface InboxAttachmentRecord {
  readonly id: string;
  readonly projectId: string;
  readonly taskId: string | null;
  readonly inboxItemId: string | null;
  readonly provider: StorageProvider;
  readonly providerFileId: string;
  readonly name: string;
  readonly relativePath: string | null;
  readonly folderWebViewLink: string | null;
  readonly mimeType: string;
  readonly sizeBytes: bigint;
  readonly webViewLink: string;
  readonly uploadedBy: { readonly id: string; readonly name: string };
  readonly createdAt: Date;
}

/** Внешняя ссылка, прикрепляемая к материалу при его создании. */
export interface CreateInboxExternalLinkData {
  url: string;
  name: string;
  uploadedById: string;
}

/** Данные для создания материала «Пачки». */
export interface CreateInboxItemData {
  studioId: string;
  projectId: string;
  source: InboxSource;
  title: string;
  summary: string | null;
  rawText: string | null;
  sender: string | null;
  status: InboxStatus;
  createdById: string;
  externalLink?: CreateInboxExternalLinkData;
}

/** Изменяемые поля материала «Пачки». */
export interface UpdateInboxItemData {
  title?: string;
  summary?: string | null;
  rawText?: string | null;
  status?: InboxStatus;
  taskId?: string | null;
}

/** Доменная запись элемента «Пачки» материалов проекта. */
export class InboxItemRecord {
  constructor(
    public readonly id: string,
    public readonly studioId: string,
    public readonly projectId: string | null,
    public readonly source: InboxSource,
    public readonly title: string,
    public readonly summary: string | null,
    public readonly rawText: string | null,
    public readonly sender: string | null,
    public readonly status: InboxStatus,
    public readonly taskId: string | null,
    public readonly createdBy: { readonly id: string; readonly name: string } | null,
    public readonly attachments: readonly InboxAttachmentRecord[],
    public readonly createdAt: Date,
    public readonly updatedAt: Date,
  ) {}

  /** Преобразует доменную запись материала в DTO-контракт API (`bigint` → `number`). */
  public toDto(): InboxItemDto {
    return {
      id: this.id,
      studioId: this.studioId,
      projectId: this.projectId,
      source: this.source,
      title: this.title,
      summary: this.summary,
      rawText: this.rawText,
      sender: this.sender,
      status: this.status,
      taskId: this.taskId,
      createdBy: this.createdBy ? { id: this.createdBy.id, name: this.createdBy.name } : null,
      attachments: this.attachments.map((attachment) => ({
        id: attachment.id,
        projectId: attachment.projectId,
        taskId: attachment.taskId,
        inboxItemId: attachment.inboxItemId,
        provider: attachment.provider,
        providerFileId: attachment.providerFileId,
        name: attachment.name,
        relativePath: attachment.relativePath,
        folderWebViewLink: attachment.folderWebViewLink,
        mimeType: attachment.mimeType,
        sizeBytes: Number(attachment.sizeBytes),
        webViewLink: attachment.webViewLink,
        uploadedBy: { id: attachment.uploadedBy.id, name: attachment.uploadedBy.name },
        createdAt: attachment.createdAt.toISOString(),
      })),
      createdAt: this.createdAt.toISOString(),
      updatedAt: this.updatedAt.toISOString(),
    };
  }
}

/**
 * Доступ к элементам «Пачки» материалов проекта в БД.
 * Реализует обобщённый интерфейс `IRepository<InboxItemRecord>` (принцип II).
 */
@Injectable()
export class InboxRepository
  implements IRepository<InboxItemRecord, CreateInboxItemData, UpdateInboxItemData>
{
  constructor(private readonly prisma: PrismaService) {}

  public async findById(id: string): Promise<InboxItemRecord | null> {
    const row = await this.prisma.inboxItem.findUnique({
      where: { id },
      include: INBOX_ITEM_INCLUDE,
    });
    return row ? this.toRecord(row) : null;
  }

  /** Ищет материал строго внутри указанного проекта. */
  public async findByIdInProject(
    projectId: string,
    itemId: string,
  ): Promise<InboxItemRecord | null> {
    const row = await this.prisma.inboxItem.findFirst({
      where: { id: itemId, projectId },
      include: INBOX_ITEM_INCLUDE,
    });
    return row ? this.toRecord(row) : null;
  }

  /** Возвращает материалы проекта (новые сверху) с опциональной фильтрацией по статусу. */
  public async findByProject(projectId: string, status?: InboxStatus): Promise<InboxItemRecord[]> {
    const rows = await this.prisma.inboxItem.findMany({
      where: {
        projectId,
        ...(status !== undefined ? { status } : {}),
      },
      include: INBOX_ITEM_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => this.toRecord(row));
  }

  /**
   * Создаёт элемент «Пачки»; если передана `externalLink`, атомарно в одной транзакции
   * создаёт вложение с `provider: StorageProvider.EXTERNAL_LINK`.
   */
  public async create(data: CreateInboxItemData): Promise<InboxItemRecord> {
    if (!data.externalLink) {
      const row = await this.prisma.inboxItem.create({
        data: {
          studioId: data.studioId,
          projectId: data.projectId,
          source: data.source,
          title: data.title,
          summary: data.summary,
          rawText: data.rawText,
          sender: data.sender,
          status: data.status,
          createdById: data.createdById,
        },
        include: INBOX_ITEM_INCLUDE,
      });
      return this.toRecord(row);
    }

    const externalLink = data.externalLink;
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.inboxItem.create({
        data: {
          studioId: data.studioId,
          projectId: data.projectId,
          source: data.source,
          title: data.title,
          summary: data.summary,
          rawText: data.rawText,
          sender: data.sender,
          status: data.status,
          createdById: data.createdById,
        },
        select: { id: true },
      });

      await tx.attachment.create({
        data: {
          projectId: data.projectId,
          inboxItemId: created.id,
          provider: StorageProvider.EXTERNAL_LINK,
          providerFileId: `link:${randomUUID()}`,
          name: externalLink.name,
          mimeType: 'text/uri-list',
          sizeBytes: BigInt(0),
          webViewLink: externalLink.url,
          uploadedById: externalLink.uploadedById,
        },
      });

      const row = await tx.inboxItem.findUniqueOrThrow({
        where: { id: created.id },
        include: INBOX_ITEM_INCLUDE,
      });
      return this.toRecord(row);
    });
  }

  /** Обновляет элемент «Пачки»; бросает `NotFoundException`, если запись не найдена. */
  public async update(id: string, data: UpdateInboxItemData): Promise<InboxItemRecord> {
    const existing = await this.prisma.inboxItem.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('Материал не найден', id, ErrorCodes.INBOX_ITEM_NOT_FOUND);
    }

    const row = await this.prisma.inboxItem.update({
      where: { id },
      data: {
        ...(data.title !== undefined ? { title: data.title } : {}),
        ...(data.summary !== undefined ? { summary: data.summary } : {}),
        ...(data.rawText !== undefined ? { rawText: data.rawText } : {}),
        ...(data.status !== undefined ? { status: data.status } : {}),
        ...(data.taskId !== undefined ? { taskId: data.taskId } : {}),
      },
      include: INBOX_ITEM_INCLUDE,
    });
    return this.toRecord(row);
  }

  /** Удаляет элемент «Пачки»; бросает `NotFoundException`, если запись не найдена. */
  public async delete(id: string): Promise<void> {
    const existing = await this.prisma.inboxItem.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('Материал не найден', id, ErrorCodes.INBOX_ITEM_NOT_FOUND);
    }

    await this.prisma.inboxItem.delete({ where: { id } });
  }

  /**
   * В одной транзакции привязывает все вложения материала к созданной задаче
   * и переводит элемент «Пачки» в статус `CONVERTED` со ссылкой на `taskId`.
   */
  public async markConvertedAndLinkAttachments(
    itemId: string,
    taskId: string,
  ): Promise<InboxItemRecord> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.inboxItem.findUnique({
        where: { id: itemId },
        select: { id: true },
      });
      if (!existing) {
        throw new NotFoundException('Материал не найден', itemId, ErrorCodes.INBOX_ITEM_NOT_FOUND);
      }

      await tx.attachment.updateMany({
        where: { inboxItemId: itemId },
        data: { taskId },
      });

      const row = await tx.inboxItem.update({
        where: { id: itemId },
        data: {
          status: InboxStatus.CONVERTED,
          taskId,
        },
        include: INBOX_ITEM_INCLUDE,
      });
      return this.toRecord(row);
    });
  }

  private toRecord(row: InboxItemRow): InboxItemRecord {
    return new InboxItemRecord(
      row.id,
      row.studioId,
      row.projectId,
      row.source as InboxSource,
      row.title,
      row.summary,
      row.rawText,
      row.sender,
      row.status as InboxStatus,
      row.taskId,
      row.createdBy ? { id: row.createdBy.id, name: row.createdBy.name } : null,
      row.attachments.map((attachment) => ({
        id: attachment.id,
        projectId: attachment.projectId,
        taskId: attachment.taskId,
        inboxItemId: attachment.inboxItemId,
        provider: attachment.provider as StorageProvider,
        providerFileId: attachment.providerFileId,
        name: attachment.name,
        relativePath: attachment.relativePath,
        folderWebViewLink: attachment.folderWebViewLink,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        webViewLink: attachment.webViewLink,
        uploadedBy: { id: attachment.uploadedBy.id, name: attachment.uploadedBy.name },
        createdAt: attachment.createdAt,
      })),
      row.createdAt,
      row.updatedAt,
    );
  }
}
