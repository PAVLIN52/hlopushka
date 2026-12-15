import { INestApplication } from '@nestjs/common';

import {
  AttachmentDto,
  BoardDto,
  ConvertInboxItemResultDto,
  InboxItemDto,
  InboxStatus,
  Priority,
  Stage,
  StorageProvider,
  StudioRole,
  StudioStorageStatusDto,
  TaskType,
} from '@hlopushka/shared';

import {
  addToStudio,
  connect,
  createProject,
  createStudio,
  createTestApp,
  resetDatabase,
  signUp,
  TestUser,
} from './helpers/test-app';

describe('Хранилище студии, «Пачка» материалов и вложения (003)', () => {
  let app: INestApplication;
  let head: TestUser;
  let member: TestUser;
  let outsider: TestUser;
  let studioId: string;
  let projectId: string;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await resetDatabase(app);

    head = await signUp(app, 'Аня');
    member = await signUp(app, 'Боря');
    outsider = await signUp(app, 'Чужой');

    studioId = await createStudio(head, 'Кадр');
    await addToStudio(head, studioId, member, StudioRole.MEMBER);

    projectId = await createProject(head, studioId, { title: 'Клип' });
    await connect(head, projectId, member);
  });

  describe('Статус и права облачного хранилища студии', () => {
    it('возвращает статус локального режима по умолчанию, запрещает управление MEMBER и чужому', async () => {
      const status = (await head.agent.get(`/api/studios/${studioId}/storage`).expect(200))
        .body as StudioStorageStatusDto;
      expect(status.connected).toBe(false);
      expect(status.provider).toBe(StorageProvider.LOCAL_DEV);
      expect(status.accountEmail).toBeNull();

      // Подключённый сотрудник студии видит статус, но не может настраивать/отключать.
      await member.agent.get(`/api/studios/${studioId}/storage`).expect(200);
      await member.agent.get(`/api/studios/${studioId}/storage/google/auth-url`).expect(403);
      await member.agent.delete(`/api/studios/${studioId}/storage`).expect(403);

      // Чужой получает 403.
      await outsider.agent.get(`/api/studios/${studioId}/storage`).expect(403);

      // Если Google OAuth не настроен в тестовом окружении, auth-url возвращает 400 STORAGE_NOT_CONNECTED.
      if (!status.oauthConfigured) {
        const res = await head.agent.get(`/api/studios/${studioId}/storage/google/auth-url`).expect(400);
        expect(res.body.code).toBe('STORAGE_NOT_CONNECTED');
      }
    });
  });

  describe('«Пачка» материалов, загрузка файлов, ссылки и конвертация в задачу в 1 клик', () => {
    it('HEAD и MEMBER добавляют материалы и файлы; HEAD конвертирует материал в задачу с переносом вложений', async () => {
      // MEMBER может добавить материал с внешней ссылкой в «Пачку».
      const createdItem = (
        await member.agent
          .post(`/api/projects/${projectId}/inbox`)
          .send({
            title: 'Референсы света от оператора',
            summary: 'Схема постановки на павильон 2',
            rawText: 'Две ARRI SkyPanel + контровой 4К.',
            sender: 'Боря',
            externalUrl: 'https://drive.google.com/file/d/ref-123/view',
            externalLinkName: 'light-plan.pdf',
          })
          .expect(201)
      ).body as InboxItemDto;

      expect(createdItem.status).toBe(InboxStatus.NEW);
      expect(createdItem.attachments).toHaveLength(1);
      expect(createdItem.attachments[0]?.provider).toBe(StorageProvider.EXTERNAL_LINK);

      // Защита от опасных схем URL (javascript:).
      const badUrl = await member.agent
        .post(`/api/projects/${projectId}/inbox`)
        .send({ title: 'XSS ссылка', externalUrl: 'javascript:alert(1)' })
        .expect(400);
      expect(badUrl.body.code).toBe('INVALID_EXTERNAL_URL');

      // MEMBER загружает реальный файл прямо к этому материалу.
      const uploaded = (
        await member.agent
          .post(`/api/projects/${projectId}/attachments/upload`)
          .field('inboxItemId', createdItem.id)
          .attach('file', Buffer.from('script-v1-content'), {
            filename: 'script-v1.txt',
            contentType: 'text/plain',
          })
          .expect(201)
      ).body as AttachmentDto;

      expect(uploaded.provider).toBe(StorageProvider.LOCAL_DEV);
      expect(uploaded.inboxItemId).toBe(createdItem.id);
      expect(uploaded.sizeBytes).toBe(17);

      // Защищённая отдача dev-файла: участник проекта получает 200, чужой — 403.
      const devFilePath = new URL(uploaded.webViewLink).pathname;
      const devFileRes = await member.agent.get(devFilePath).expect(200);
      expect(devFileRes.text).toBe('script-v1-content');
      await outsider.agent.get(devFilePath).expect(403);

      // MEMBER не может редактировать, удалять или конвертировать материал и удалять вложения.
      await member.agent
        .patch(`/api/projects/${projectId}/inbox/${createdItem.id}`)
        .send({ status: InboxStatus.ARCHIVED })
        .expect(403);
      await member.agent.post(`/api/projects/${projectId}/inbox/${createdItem.id}/convert-to-task`).send({}).expect(403);
      await member.agent.delete(`/api/projects/${projectId}/inbox/${createdItem.id}`).expect(403);
      await member.agent.delete(`/api/projects/${projectId}/attachments/${uploaded.id}`).expect(403);

      // HEAD конвертирует материал в задачу в 1 клик.
      const converted = (
        await head.agent
          .post(`/api/projects/${projectId}/inbox/${createdItem.id}/convert-to-task`)
          .send({
            type: TaskType.SHOOTING,
            priority: Priority.HIGH,
            assigneeId: member.id,
          })
          .expect(201)
      ).body as ConvertInboxItemResultDto;

      expect(converted.item.status).toBe(InboxStatus.CONVERTED);
      expect(converted.item.taskId).toBe(converted.task.id);
      expect(converted.task.stage).toBe(Stage.TODO);
      expect(converted.task.title).toBe('Референсы света от оператора');

      // Повторная конвертация запрещена.
      await head.agent
        .post(`/api/projects/${projectId}/inbox/${createdItem.id}/convert-to-task`)
        .send({})
        .expect(400);

      // Задача появилась на доске, а оба вложения перенесены на неё!
      const board = (await head.agent.get(`/api/projects/${projectId}/board`).expect(200)).body as BoardDto;
      const todoTasks = board.columns.find((c) => c.stage === Stage.TODO)?.tasks ?? [];
      expect(todoTasks.some((t) => t.id === converted.task.id)).toBe(true);

      const taskAttachments = (
        await member.agent.get(`/api/projects/${projectId}/attachments?taskId=${converted.task.id}`).expect(200)
      ).body as AttachmentDto[];
      expect(taskAttachments).toHaveLength(2);

      // Прикрепление внешней ссылки прямо к задаче + удаление HEAD.
      const linkAttachment = (
        await member.agent
          .post(`/api/projects/${projectId}/attachments/link`)
          .send({
            name: 'Черновой монтаж на Frame.io',
            url: 'https://frame.io/presentations/demo-123',
            taskId: converted.task.id,
          })
          .expect(201)
      ).body as AttachmentDto;
      expect(linkAttachment.taskId).toBe(converted.task.id);

      await head.agent.delete(`/api/projects/${projectId}/attachments/${uploaded.id}`).expect(204);
      await head.agent.delete(`/api/projects/${projectId}/attachments/${linkAttachment.id}`).expect(204);
    });
  });
});
