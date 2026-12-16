import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AttachmentDto, StorageProvider } from '@hlopushka/shared';

import { IRepository } from '@/core/collections';
import { ErrorCodes, NotFoundException } from '@/core/exceptions';

import { PrismaService } from '@/infrastructure/prisma/prisma.service';

const ATTACHMENT_INCLUDE = {
  uploadedBy: { select: { id: true, name: true } },
} as const;

type AttachmentRow = Prisma.AttachmentGetPayload<{ include: typeof ATTACHMENT_INCLUDE }>;

/** Доменная запись вложения (с `sizeBytes: bigint` как в БД). */
export interface AttachmentRecord {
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

/** Данные для создания записи вложения в БД. */
export interface CreateAttachmentData {
  projectId: string;
  taskId?: string | null;
  inboxItemId?: string | null;
  provider: StorageProvider;
  providerFileId: string;
  name: string;
  relativePath?: string | null;
  folderWebViewLink?: string | null;
  mimeType: string;
  sizeBytes: bigint;
  webViewLink: string;
  uploadedById: string;
}

/** Фильтр списка вложений внутри проекта. */
export interface AttachmentFilter {
  taskId?: string;
  inboxItemId?: string;
}

/** Контекст проекта и его студии для выбора провайдера и пути папок в облаке. */
export interface ProjectWithStudio {
  readonly id: string;
  readonly title: string;
  readonly studioId: string;
  readonly studioName: string;
}

/** Преобразует запись вложения в API-DTO (с конвертацией `sizeBytes: bigint` → `number`). */
export function toAttachmentDto(row: AttachmentRecord): AttachmentDto {
  return {
    id: row.id,
    projectId: row.projectId,
    taskId: row.taskId,
    inboxItemId: row.inboxItemId,
    provider: row.provider,
    providerFileId: row.providerFileId,
    name: row.name,
    relativePath: row.relativePath,
    folderWebViewLink: row.folderWebViewLink,
    mimeType: row.mimeType,
    sizeBytes: Number(row.sizeBytes),
    webViewLink: row.webViewLink,
    uploadedBy: { id: row.uploadedBy.id, name: row.uploadedBy.name },
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Доступ к метаданным вложений и проверкам целостности связей внутри проекта.
 * Реализует обобщённый интерфейс `IRepository<AttachmentRecord>` (принцип II).
 */
@Injectable()
export class AttachmentsRepository
  implements IRepository<AttachmentRecord, CreateAttachmentData, Partial<CreateAttachmentData>>
{
  constructor(private readonly prisma: PrismaService) {}

  public async findById(id: string): Promise<AttachmentRecord | null> {
    const row = await this.prisma.attachment.findUnique({
      where: { id },
      include: ATTACHMENT_INCLUDE,
    });
    return row ? this.toRecord(row) : null;
  }

  /** Ищет вложение строго внутри указанного проекта. */
  public async findByIdInProject(
    projectId: string,
    attachmentId: string,
  ): Promise<AttachmentRecord | null> {
    const row = await this.prisma.attachment.findFirst({
      where: { id: attachmentId, projectId },
      include: ATTACHMENT_INCLUDE,
    });
    return row ? this.toRecord(row) : null;
  }

  /** Возвращает вложения проекта (с опциональной фильтрацией по задаче или материалу), новые сверху. */
  public async findByProject(
    projectId: string,
    filter?: AttachmentFilter,
  ): Promise<AttachmentRecord[]> {
    const rows = await this.prisma.attachment.findMany({
      where: {
        projectId,
        ...(filter?.taskId !== undefined ? { taskId: filter.taskId } : {}),
        ...(filter?.inboxItemId !== undefined ? { inboxItemId: filter.inboxItemId } : {}),
      },
      include: ATTACHMENT_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row) => this.toRecord(row));
  }

  public async create(data: CreateAttachmentData): Promise<AttachmentRecord> {
    const row = await this.prisma.attachment.create({
      data: {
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
        uploadedById: data.uploadedById,
      },
      include: ATTACHMENT_INCLUDE,
    });
    return this.toRecord(row);
  }

  public async update(id: string, data: Partial<CreateAttachmentData>): Promise<AttachmentRecord> {
    const existing = await this.prisma.attachment.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('Вложение не найдено', id, ErrorCodes.ATTACHMENT_NOT_FOUND);
    }

    const row = await this.prisma.attachment.update({
      where: { id },
      data: {
        ...(data.projectId !== undefined ? { projectId: data.projectId } : {}),
        ...(data.taskId !== undefined ? { taskId: data.taskId } : {}),
        ...(data.inboxItemId !== undefined ? { inboxItemId: data.inboxItemId } : {}),
        ...(data.provider !== undefined ? { provider: data.provider } : {}),
        ...(data.providerFileId !== undefined ? { providerFileId: data.providerFileId } : {}),
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.relativePath !== undefined ? { relativePath: data.relativePath } : {}),
        ...(data.folderWebViewLink !== undefined
          ? { folderWebViewLink: data.folderWebViewLink }
          : {}),
        ...(data.mimeType !== undefined ? { mimeType: data.mimeType } : {}),
        ...(data.sizeBytes !== undefined ? { sizeBytes: data.sizeBytes } : {}),
        ...(data.webViewLink !== undefined ? { webViewLink: data.webViewLink } : {}),
        ...(data.uploadedById !== undefined ? { uploadedById: data.uploadedById } : {}),
      },
      include: ATTACHMENT_INCLUDE,
    });
    return this.toRecord(row);
  }

  public async delete(id: string): Promise<void> {
    const existing = await this.prisma.attachment.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('Вложение не найдено', id, ErrorCodes.ATTACHMENT_NOT_FOUND);
    }
    await this.prisma.attachment.delete({ where: { id } });
  }

  /** Пакетно удаляет вложения по списку идентификаторов. */
  public async deleteManyByIds(ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const result = await this.prisma.attachment.deleteMany({
      where: { id: { in: [...ids] } },
    });
    return result.count;
  }

  /** Проверяет, есть ли в проекте другие вложения, ссылающиеся на ту же папку Google Диска. */
  public async countOtherAttachmentsWithFolderLink(
    projectId: string,
    folderWebViewLink: string,
    excludeIds: readonly string[],
  ): Promise<number> {
    return this.prisma.attachment.count({
      where: {
        projectId,
        folderWebViewLink,
        id: { notIn: [...excludeIds] },
      },
    });
  }

  /** Проверяет, привязан ли файл провайдера уже к какому-либо вложению в БД. */
  public async existsByProviderFileId(providerFileId: string): Promise<boolean> {
    const row = await this.prisma.attachment.findFirst({
      where: { providerFileId },
      select: { id: true },
    });
    return row !== null;
  }

  /** Возвращает проект и данные его студии (для определения облачного хранилища и папок). */
  public async findProjectWithStudio(projectId: string): Promise<ProjectWithStudio | null> {
    const row = await this.prisma.project.findUnique({
      where: { id: projectId },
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

  /** Проверяет, что задача принадлежит указанному проекту. */
  public async taskExistsInProject(projectId: string, taskId: string): Promise<boolean> {
    const row = await this.prisma.task.findFirst({
      where: { id: taskId, projectId },
      select: { id: true },
    });
    return row !== null;
  }

  /** Проверяет, что элемент «Пачки» принадлежит указанному проекту. */
  public async inboxItemExistsInProject(projectId: string, inboxItemId: string): Promise<boolean> {
    const row = await this.prisma.inboxItem.findFirst({
      where: { id: inboxItemId, projectId },
      select: { id: true },
    });
    return row !== null;
  }

  /** Преобразует запись репозитория в DTO ответа API (`sizeBytes: bigint` → `number`). */
  public toDto(row: AttachmentRecord): AttachmentDto {
    return toAttachmentDto(row);
  }

  private toRecord(row: AttachmentRow): AttachmentRecord {
    return {
      id: row.id,
      projectId: row.projectId,
      taskId: row.taskId,
      inboxItemId: row.inboxItemId,
      provider: row.provider as StorageProvider,
      providerFileId: row.providerFileId,
      name: row.name,
      relativePath: row.relativePath,
      folderWebViewLink: row.folderWebViewLink,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      webViewLink: row.webViewLink,
      uploadedBy: { id: row.uploadedBy.id, name: row.uploadedBy.name },
      createdAt: row.createdAt,
    };
  }
}
