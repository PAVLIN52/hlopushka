import { Injectable } from '@nestjs/common';

import {
  ConvertInboxItemResultDto,
  ConvertInboxItemToTaskDto,
  CreateInboxItemDto as CreateInboxItemContract,
  InboxItemDto,
  InboxSource,
  InboxStatus,
  Priority,
  Stage,
  TaskType,
  UpdateInboxItemDto as UpdateInboxItemContract,
} from '@hlopushka/shared';

import { ErrorCodes, NotFoundException, ValidationException } from '@/core/exceptions';

import { ProjectsService } from '@/modules/projects/projects.service';
import { TasksService } from '@/modules/tasks/tasks.service';

import { CreateInboxExternalLinkData, InboxItemRecord, InboxRepository } from './inbox.repository';

/**
 * Бизнес-логика «Пачки» материалов проекта: просмотр, добавление вручную (включая
 * внешние ссылки с проверкой протокола), редактирование, удаление и конвертация
 * в задачу на канбан-доске в один клик с переносом вложений.
 */
@Injectable()
export class InboxService {
  constructor(
    private readonly repository: InboxRepository,
    private readonly projects: ProjectsService,
    private readonly tasks: TasksService,
  ) {}

  /** Возвращает материалы «Пачки» проекта (новые сверху), опционально фильтруя по статусу. */
  public async list(projectId: string, status?: InboxStatus): Promise<InboxItemDto[]> {
    const items = await this.repository.findByProject(projectId, status);
    return items.map((item) => item.toDto());
  }

  /**
   * Добавляет материал вручную в «Пачку» проекта; если задан `externalUrl`,
   * проверяет протокол (`http:` / `https:`) и создаёт связанное вложение `EXTERNAL_LINK`.
   */
  public async create(
    projectId: string,
    userId: string,
    dto: CreateInboxItemContract,
  ): Promise<InboxItemDto> {
    let externalLink: CreateInboxExternalLinkData | undefined;
    if (dto.externalUrl !== undefined && dto.externalUrl.trim().length > 0) {
      const normalizedUrl = dto.externalUrl.trim();
      const parsed = this.validateExternalUrl(normalizedUrl);
      const fallbackName = parsed.hostname || dto.title.trim();
      externalLink = {
        url: normalizedUrl,
        name: (dto.externalLinkName?.trim() || fallbackName).slice(0, 255),
        uploadedById: userId,
      };
    }

    const project = await this.projects.getById(projectId);
    const created = await this.repository.create({
      studioId: project.studioId,
      projectId,
      source: InboxSource.MANUAL,
      title: dto.title.trim(),
      summary: dto.summary?.trim() ? dto.summary.trim() : null,
      rawText: dto.rawText?.trim() ? dto.rawText : null,
      sender: dto.sender?.trim() ? dto.sender.trim() : null,
      status: InboxStatus.NEW,
      createdById: userId,
      externalLink,
    });
    return created.toDto();
  }

  /** Обновляет материал внутри проекта. */
  public async update(
    projectId: string,
    itemId: string,
    dto: UpdateInboxItemContract,
  ): Promise<InboxItemDto> {
    await this.requireInProject(projectId, itemId);

    const updated = await this.repository.update(itemId, {
      ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
      ...(dto.summary !== undefined
        ? { summary: dto.summary === null ? null : dto.summary.trim() || null }
        : {}),
      ...(dto.rawText !== undefined
        ? { rawText: dto.rawText === null ? null : dto.rawText.trim() ? dto.rawText : null }
        : {}),
      ...(dto.status !== undefined ? { status: dto.status } : {}),
    });
    return updated.toDto();
  }

  /** Удаляет материал из «Пачки» проекта. */
  public async remove(projectId: string, itemId: string): Promise<void> {
    await this.requireInProject(projectId, itemId);
    await this.repository.delete(itemId);
  }

  /**
   * Конвертирует материал «Пачки» в задачу в колонке `Stage.TODO`, переносит все его
   * вложения на созданную задачу и помечает материал как `InboxStatus.CONVERTED`.
   */
  public async convertToTask(
    projectId: string,
    itemId: string,
    headId: string,
    dto: ConvertInboxItemToTaskDto,
  ): Promise<ConvertInboxItemResultDto> {
    const item = await this.requireInProject(projectId, itemId);

    if (item.status === InboxStatus.CONVERTED && item.taskId !== null) {
      throw new ValidationException(
        'Материал уже переведён в задачу',
        item.taskId,
        ErrorCodes.VALIDATION,
      );
    }

    const description =
      dto.description ?? ([item.summary, item.rawText].filter(Boolean).join('\n\n') || undefined);

    const { task: createdTask } = await this.tasks.create(projectId, headId, {
      title: dto.title ?? item.title,
      description,
      type: dto.type ?? TaskType.OTHER,
      priority: dto.priority ?? Priority.MEDIUM,
      stage: Stage.TODO,
      assigneeId: dto.assigneeId,
      deadline: dto.deadline,
    });

    const updatedItem = await this.repository.markConvertedAndLinkAttachments(
      itemId,
      createdTask.id,
    );

    return { item: updatedItem.toDto(), task: createdTask };
  }

  private async requireInProject(projectId: string, itemId: string): Promise<InboxItemRecord> {
    const item = await this.repository.findByIdInProject(projectId, itemId);
    if (!item) {
      throw new NotFoundException('Материал не найден', itemId, ErrorCodes.INBOX_ITEM_NOT_FOUND);
    }
    return item;
  }

  private validateExternalUrl(rawUrl: string): URL {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new ValidationException(
        'Разрешены только ссылки http:// или https://',
        rawUrl,
        ErrorCodes.INVALID_EXTERNAL_URL,
      );
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new ValidationException(
        'Разрешены только ссылки http:// или https://',
        rawUrl,
        ErrorCodes.INVALID_EXTERNAL_URL,
      );
    }

    return parsed;
  }
}
