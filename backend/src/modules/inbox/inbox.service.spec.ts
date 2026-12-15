import {
  CreateTaskDto,
  InboxSource,
  InboxStatus,
  Priority,
  Stage,
  StorageProvider,
  TaskDto,
  TaskType,
} from '@hlopushka/shared';

import { ErrorCodes, NotFoundException, ValidationException } from '@/core/exceptions';

import { Project } from '@/modules/projects/entities/project.entity';
import { ProjectsService } from '@/modules/projects/projects.service';
import { ITaskWriteResult, TasksService } from '@/modules/tasks/tasks.service';

import {
  CreateInboxItemData,
  InboxAttachmentRecord,
  InboxItemRecord,
  InboxRepository,
  UpdateInboxItemData,
} from './inbox.repository';
import { InboxService } from './inbox.service';

const STUDIO_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_1 = '22222222-2222-4222-8222-222222222222';
const PROJECT_2 = '33333333-3333-4333-8333-333333333333';
const HEAD_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MEMBER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TASK_1 = '99999999-9999-4999-8999-999999999999';

const USERS: Record<string, { id: string; name: string }> = {
  [HEAD_ID]: { id: HEAD_ID, name: 'Аня' },
  [MEMBER_ID]: { id: MEMBER_ID, name: 'Боря' },
};

const NOW = new Date('2026-12-15T18:00:00.000Z');

class FakeInboxRepository {
  public readonly store = new Map<string, InboxItemRecord>();
  private seqCounter = 0;
  private attachmentCounter = 0;

  public async findById(id: string): Promise<InboxItemRecord | null> {
    return this.store.get(id) ?? null;
  }

  public async findByIdInProject(
    projectId: string,
    itemId: string,
  ): Promise<InboxItemRecord | null> {
    const found = this.store.get(itemId);
    return found && found.projectId === projectId ? found : null;
  }

  public async findByProject(projectId: string, status?: InboxStatus): Promise<InboxItemRecord[]> {
    return [...this.store.values()]
      .filter((item) => item.projectId === projectId && (status === undefined || item.status === status))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  public async create(data: CreateInboxItemData): Promise<InboxItemRecord> {
    this.seqCounter += 1;
    const id = `00000000-0000-4000-8000-${String(this.seqCounter).padStart(12, '0')}`;
    const createdAt = new Date(NOW.getTime() + this.seqCounter * 1000);

    const attachments: InboxAttachmentRecord[] = [];
    if (data.externalLink) {
      this.attachmentCounter += 1;
      const uploader = USERS[data.externalLink.uploadedById] ?? {
        id: data.externalLink.uploadedById,
        name: 'Пользователь',
      };
      attachments.push({
        id: `10000000-0000-4000-8000-${String(this.attachmentCounter).padStart(12, '0')}`,
        projectId: data.projectId,
        taskId: null,
        inboxItemId: id,
        provider: StorageProvider.EXTERNAL_LINK,
        providerFileId: `link:${this.attachmentCounter}`,
        name: data.externalLink.name,
        relativePath: null,
        folderWebViewLink: null,
        mimeType: 'text/uri-list',
        sizeBytes: BigInt(0),
        webViewLink: data.externalLink.url,
        uploadedBy: uploader,
        createdAt,
      });
    }

    const record = new InboxItemRecord(
      id,
      data.studioId,
      data.projectId,
      data.source,
      data.title,
      data.summary,
      data.rawText,
      data.sender,
      data.status,
      null,
      USERS[data.createdById] ?? null,
      attachments,
      createdAt,
      createdAt,
    );
    this.store.set(id, record);
    return record;
  }

  public async update(id: string, data: UpdateInboxItemData): Promise<InboxItemRecord> {
    const existing = this.store.get(id);
    if (!existing) {
      throw new NotFoundException('Материал не найден', id, ErrorCodes.INBOX_ITEM_NOT_FOUND);
    }

    const updated = new InboxItemRecord(
      existing.id,
      existing.studioId,
      existing.projectId,
      existing.source,
      data.title !== undefined ? data.title : existing.title,
      data.summary !== undefined ? data.summary : existing.summary,
      data.rawText !== undefined ? data.rawText : existing.rawText,
      existing.sender,
      data.status !== undefined ? data.status : existing.status,
      data.taskId !== undefined ? data.taskId : existing.taskId,
      existing.createdBy,
      existing.attachments,
      existing.createdAt,
      new Date(existing.updatedAt.getTime() + 1000),
    );
    this.store.set(id, updated);
    return updated;
  }

  public async delete(id: string): Promise<void> {
    if (!this.store.delete(id)) {
      throw new NotFoundException('Материал не найден', id, ErrorCodes.INBOX_ITEM_NOT_FOUND);
    }
  }

  public async markConvertedAndLinkAttachments(
    itemId: string,
    taskId: string,
  ): Promise<InboxItemRecord> {
    const existing = this.store.get(itemId);
    if (!existing) {
      throw new NotFoundException('Материал не найден', itemId, ErrorCodes.INBOX_ITEM_NOT_FOUND);
    }

    const linkedAttachments = existing.attachments.map((attachment) => ({
      ...attachment,
      taskId,
    }));

    const updated = new InboxItemRecord(
      existing.id,
      existing.studioId,
      existing.projectId,
      existing.source,
      existing.title,
      existing.summary,
      existing.rawText,
      existing.sender,
      InboxStatus.CONVERTED,
      taskId,
      existing.createdBy,
      linkedAttachments,
      existing.createdAt,
      new Date(existing.updatedAt.getTime() + 1000),
    );
    this.store.set(itemId, updated);
    return updated;
  }

  public addAttachment(itemId: string, attachment: InboxAttachmentRecord): void {
    const existing = this.store.get(itemId);
    if (!existing) throw new Error(`Unknown inbox item ${itemId}`);

    this.store.set(
      itemId,
      new InboxItemRecord(
        existing.id,
        existing.studioId,
        existing.projectId,
        existing.source,
        existing.title,
        existing.summary,
        existing.rawText,
        existing.sender,
        existing.status,
        existing.taskId,
        existing.createdBy,
        [...existing.attachments, attachment],
        existing.createdAt,
        existing.updatedAt,
      ),
    );
  }
}

class FakeProjectsService {
  private readonly projects = new Map<string, Project>([
    [PROJECT_1, new Project(PROJECT_1, STUDIO_ID, 'Клип', null, null, NOW, NOW)],
    [PROJECT_2, new Project(PROJECT_2, STUDIO_ID, 'Реклама', null, null, NOW, NOW)],
  ]);

  public async getById(projectId: string): Promise<Project> {
    const project = this.projects.get(projectId);
    if (!project) {
      throw new NotFoundException('Проект не найден', projectId, ErrorCodes.PROJECT_NOT_FOUND);
    }
    return project;
  }
}

class FakeTasksService {
  public readonly createdCalls: Array<{
    projectId: string;
    authorId: string;
    dto: CreateTaskDto;
  }> = [];

  public async create(
    projectId: string,
    authorId: string,
    dto: CreateTaskDto,
  ): Promise<ITaskWriteResult> {
    this.createdCalls.push({ projectId, authorId, dto });
    const assignee = dto.assigneeId ? (USERS[dto.assigneeId] ?? null) : null;
    const task: TaskDto = {
      id: TASK_1,
      title: dto.title,
      description: dto.description ?? null,
      type: dto.type,
      stage: dto.stage ?? Stage.TODO,
      rank: 'a0',
      priority: dto.priority ?? Priority.MEDIUM,
      assignee,
      deadline: dto.deadline ?? null,
      authorId,
      version: 0,
      isOverdue: false,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    };
    return { task, warnings: [] };
  }
}

describe('InboxService', () => {
  let repo: FakeInboxRepository;
  let projects: FakeProjectsService;
  let tasks: FakeTasksService;
  let service: InboxService;

  beforeEach(() => {
    repo = new FakeInboxRepository();
    projects = new FakeProjectsService();
    tasks = new FakeTasksService();
    service = new InboxService(
      repo as unknown as InboxRepository,
      projects as unknown as ProjectsService,
      tasks as unknown as TasksService,
    );
  });

  describe('create & list', () => {
    it('создаёт материал без ссылки с MANUAL и NEW, подставляя studioId из проекта', async () => {
      const created = await service.create(PROJECT_1, MEMBER_ID, {
        title: '  Правки от клиента по титрам  ',
        summary: 'Заменить шрифт в финальной заставке',
        rawText: 'Просим сделать шрифт крупнее на 01:42',
        sender: 'Клиент (Telegram)',
      });

      expect(created.studioId).toBe(STUDIO_ID);
      expect(created.projectId).toBe(PROJECT_1);
      expect(created.source).toBe(InboxSource.MANUAL);
      expect(created.status).toBe(InboxStatus.NEW);
      expect(created.title).toBe('Правки от клиента по титрам');
      expect(created.summary).toBe('Заменить шрифт в финальной заставке');
      expect(created.rawText).toBe('Просим сделать шрифт крупнее на 01:42');
      expect(created.sender).toBe('Клиент (Telegram)');
      expect(created.taskId).toBeNull();
      expect(created.createdBy).toEqual({ id: MEMBER_ID, name: 'Боря' });
      expect(created.attachments).toEqual([]);
    });

    it('создаёт материал с валидной https:// ссылкой и вложением EXTERNAL_LINK', async () => {
      const created = await service.create(PROJECT_1, HEAD_ID, {
        title: 'Исходники с камеры B',
        externalUrl: 'https://drive.google.com/file/d/abc123/view',
        externalLinkName: 'Камера B — исходники',
      });

      expect(created.attachments).toHaveLength(1);
      expect(created.attachments[0]).toMatchObject({
        projectId: PROJECT_1,
        inboxItemId: created.id,
        taskId: null,
        provider: StorageProvider.EXTERNAL_LINK,
        name: 'Камера B — исходники',
        webViewLink: 'https://drive.google.com/file/d/abc123/view',
        sizeBytes: 0,
        uploadedBy: { id: HEAD_ID, name: 'Аня' },
      });
      expect(typeof created.attachments[0]?.sizeBytes).toBe('number');
    });

    it('использует hostname в качестве имени ссылки, если externalLinkName не указан', async () => {
      const created = await service.create(PROJECT_1, HEAD_ID, {
        title: 'Референсы монтажа',
        externalUrl: 'http://frame.io/presentations/demo',
      });

      expect(created.attachments).toHaveLength(1);
      expect(created.attachments[0]?.name).toBe('frame.io');
    });

    it.each([
      'javascript:alert(1)',
      'JAVASCRIPT:void(0)',
      'data:text/html,<script>alert(1)</script>',
      'ftp://files.example.com/archive.zip',
      'not-a-valid-url',
    ])('отклоняет недопустимый externalUrl (%s) с INVALID_EXTERNAL_URL', async (badUrl) => {
      await expect(
        service.create(PROJECT_1, MEMBER_ID, {
          title: 'Опасная ссылка',
          externalUrl: badUrl,
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.INVALID_EXTERNAL_URL,
      });

      expect(repo.store.size).toBe(0);
    });

    it('возвращает список материалов проекта (новые сверху) с фильтрацией по статусу', async () => {
      const first = await service.create(PROJECT_1, HEAD_ID, { title: 'Первый' });
      const second = await service.create(PROJECT_1, HEAD_ID, { title: 'Второй' });
      await service.update(PROJECT_1, first.id, { status: InboxStatus.FILED });
      await service.create(PROJECT_2, HEAD_ID, { title: 'Чужой проект' });

      const allInProject1 = await service.list(PROJECT_1);
      expect(allInProject1.map((item) => item.id)).toEqual([second.id, first.id]);

      const onlyFiled = await service.list(PROJECT_1, InboxStatus.FILED);
      expect(onlyFiled.map((item) => item.id)).toEqual([first.id]);
    });
  });

  describe('update & remove', () => {
    it('обновляет поля материала, включая очистку summary/rawText через null и смену статуса', async () => {
      const created = await service.create(PROJECT_1, HEAD_ID, {
        title: 'Черновик',
        summary: 'Кратко',
        rawText: 'Полный текст',
      });

      const updated = await service.update(PROJECT_1, created.id, {
        title: 'Обновлённое название',
        summary: null,
        rawText: null,
        status: InboxStatus.ARCHIVED,
      });

      expect(updated.title).toBe('Обновлённое название');
      expect(updated.summary).toBeNull();
      expect(updated.rawText).toBeNull();
      expect(updated.status).toBe(InboxStatus.ARCHIVED);
    });

    it('бросает INBOX_ITEM_NOT_FOUND при редактировании материала из другого проекта', async () => {
      const created = await service.create(PROJECT_1, HEAD_ID, { title: 'Материал' });

      await expect(
        service.update(PROJECT_2, created.id, { title: 'Попытка' }),
      ).rejects.toMatchObject({
        code: ErrorCodes.INBOX_ITEM_NOT_FOUND,
      });
    });

    it('удаляет материал и бросает INBOX_ITEM_NOT_FOUND при повторном удалении', async () => {
      const created = await service.create(PROJECT_1, HEAD_ID, { title: 'На удаление' });

      await service.remove(PROJECT_1, created.id);
      expect(repo.store.has(created.id)).toBe(false);

      await expect(service.remove(PROJECT_1, created.id)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('convertToTask', () => {
    it('создаёт задачу в Stage.TODO, переносит вложения с bigint sizeBytes и переводит материал в CONVERTED', async () => {
      const created = await service.create(PROJECT_1, MEMBER_ID, {
        title: 'Цветокоррекция сцены 3',
        summary: 'Сделать теплее скинтон',
        rawText: 'Таймкод 00:45–01:10, референс во вложении',
        externalUrl: 'https://disk.yandex.ru/d/ref-scene-3',
        externalLinkName: 'Референсы LUT',
      });

      repo.addAttachment(created.id, {
        id: '20000000-0000-4000-8000-000000000001',
        projectId: PROJECT_1,
        taskId: null,
        inboxItemId: created.id,
        provider: StorageProvider.GOOGLE_DRIVE,
        providerFileId: 'gd-file-42',
        name: 'scene3_grade.cube',
        relativePath: null,
        folderWebViewLink: null,
        mimeType: 'application/octet-stream',
        sizeBytes: BigInt(1048576),
        webViewLink: 'https://drive.google.com/file/d/gd-file-42/view',
        uploadedBy: { id: MEMBER_ID, name: 'Боря' },
        createdAt: NOW,
      });

      const result = await service.convertToTask(PROJECT_1, created.id, HEAD_ID, {});

      expect(tasks.createdCalls).toHaveLength(1);
      expect(tasks.createdCalls[0]).toEqual({
        projectId: PROJECT_1,
        authorId: HEAD_ID,
        dto: {
          title: 'Цветокоррекция сцены 3',
          description: 'Сделать теплее скинтон\n\nТаймкод 00:45–01:10, референс во вложении',
          type: TaskType.OTHER,
          priority: Priority.MEDIUM,
          stage: Stage.TODO,
          assigneeId: undefined,
          deadline: undefined,
        },
      });

      expect(result.task.id).toBe(TASK_1);
      expect(result.item.status).toBe(InboxStatus.CONVERTED);
      expect(result.item.taskId).toBe(TASK_1);
      expect(result.item.attachments).toHaveLength(2);
      expect(result.item.attachments.every((a) => a.taskId === TASK_1)).toBe(true);
      expect(result.item.attachments[1]?.sizeBytes).toBe(1048576);
    });

    it('применяет переопределённые поля задачи из ConvertInboxItemToTaskDto', async () => {
      const created = await service.create(PROJECT_1, MEMBER_ID, {
        title: 'Исходное название',
        summary: 'Исходное описание',
      });

      await service.convertToTask(PROJECT_1, created.id, HEAD_ID, {
        title: 'Финальный монтаж тизера',
        description: 'Собрать 15-секундную версию',
        type: TaskType.EDITING,
        priority: Priority.HIGH,
        assigneeId: MEMBER_ID,
        deadline: '2026-12-20T15:00:00.000Z',
      });

      expect(tasks.createdCalls[0]?.dto).toEqual({
        title: 'Финальный монтаж тизера',
        description: 'Собрать 15-секундную версию',
        type: TaskType.EDITING,
        priority: Priority.HIGH,
        stage: Stage.TODO,
        assigneeId: MEMBER_ID,
        deadline: '2026-12-20T15:00:00.000Z',
      });
    });

    it('запрещает повторную конвертацию уже переведённого материала', async () => {
      const created = await service.create(PROJECT_1, MEMBER_ID, { title: 'Озвучка' });

      await service.convertToTask(PROJECT_1, created.id, HEAD_ID, {});
      expect(tasks.createdCalls).toHaveLength(1);

      await expect(service.convertToTask(PROJECT_1, created.id, HEAD_ID, {})).rejects.toThrow(
        ValidationException,
      );
      await expect(
        service.convertToTask(PROJECT_1, created.id, HEAD_ID, {}),
      ).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION,
      });

      expect(tasks.createdCalls).toHaveLength(1);
    });

    it('бросает INBOX_ITEM_NOT_FOUND при конвертации чужого или несуществующего материала', async () => {
      const created = await service.create(PROJECT_1, HEAD_ID, { title: 'Материал' });

      await expect(
        service.convertToTask(PROJECT_2, created.id, HEAD_ID, {}),
      ).rejects.toMatchObject({
        code: ErrorCodes.INBOX_ITEM_NOT_FOUND,
      });
    });
  });
});
