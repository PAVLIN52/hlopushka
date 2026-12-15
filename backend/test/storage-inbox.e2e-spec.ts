import { INestApplication } from '@nestjs/common';
import type { Response as SupertestResponse } from 'supertest';

import {
  AttachmentDto,
  BoardDto,
  ConvertInboxItemResultDto,
  InboxItemDto,
  InboxStatus,
  Priority,
  ResumableUploadSessionDto,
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

  describe('Resumable Upload и папки', () => {
    const parseBinaryResponse = (
      res: SupertestResponse,
      callback: (err: Error | null, body: Buffer) => void,
    ): void => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer | string) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      res.on('end', () => callback(null, Buffer.concat(chunks)));
      res.on('error', (err: Error) => callback(err, Buffer.alloc(0)));
    };

    it('выполняет одноразовый PUT resumable upload с вложенным relativePath и одноразовым complete', async () => {
      const inboxItem = (
        await head.agent
          .post(`/api/projects/${projectId}/inbox`)
          .send({ title: 'Исходники со съёмки День 1' })
          .expect(201)
      ).body as InboxItemDto;

      const payload = Buffer.from('video-bytes!');
      expect(payload.length).toBe(12);

      const session = (
        await head.agent
          .post(`/api/projects/${projectId}/attachments/upload-sessions`)
          .send({
            fileName: 'A001.mp4',
            mimeType: 'video/mp4',
            sizeBytes: payload.length,
            relativePath: 'День 1/Камера A/A001.mp4',
            inboxItemId: inboxItem.id,
          })
          .expect(201)
      ).body as ResumableUploadSessionDto;

      expect(typeof session.sessionId).toBe('string');
      expect(session.sessionId.length).toBeGreaterThan(0);
      expect(session.directToProvider).toBe(false);
      expect(session.chunkSizeBytes).toBeGreaterThan(0);

      const uploadPath = new URL(session.uploadUrl).pathname;
      expect(uploadPath).toMatch(/^\/api\/storage\/dev-upload\/[0-9a-f-]+$/i);

      const putRes = await head.agent
        .put(uploadPath)
        .set('Content-Type', 'application/octet-stream')
        .send(payload)
        .expect(200);

      expect(typeof putRes.body.id).toBe('string');
      expect(putRes.body.size).toBe(12);

      const completed = (
        await head.agent
          .post(`/api/projects/${projectId}/attachments/upload-sessions/${session.sessionId}/complete`)
          .send({ providerFileId: putRes.body.id as string })
          .expect(201)
      ).body as AttachmentDto;

      expect(completed.name).toBe('A001.mp4');
      expect(completed.relativePath).toBe('День 1/Камера A/A001.mp4');
      expect(completed.sizeBytes).toBe(12);
      expect(completed.inboxItemId).toBe(inboxItem.id);
      expect(completed.provider).toBe(StorageProvider.LOCAL_DEV);
      expect(completed.providerFileId).toBe(putRes.body.id);

      const downloaded = await head.agent
        .get(`/api/storage/dev-files/${completed.providerFileId}`)
        .buffer(true)
        .parse(parseBinaryResponse)
        .expect(200);

      expect(Buffer.isBuffer(downloaded.body)).toBe(true);
      expect((downloaded.body as Buffer).equals(payload)).toBe(true);

      // Повторный вызов complete для той же одноразовой сессии должен вернуть 404.
      const secondComplete = await head.agent
        .post(`/api/projects/${projectId}/attachments/upload-sessions/${session.sessionId}/complete`)
        .send({})
        .expect(404);
      expect(secondComplete.body.code).toBe('UPLOAD_SESSION_NOT_FOUND');
    });

    it('поддерживает чанковую загрузку (308 Resume Incomplete -> 200 OK) и выдаёт собранный файл', async () => {
      const fullPayload = Buffer.from('0123456789');
      expect(fullPayload.length).toBe(10);

      const session = (
        await head.agent
          .post(`/api/projects/${projectId}/attachments/upload-sessions`)
          .send({
            fileName: 'chunked.bin',
            mimeType: 'application/octet-stream',
            sizeBytes: fullPayload.length,
          })
          .expect(201)
      ).body as ResumableUploadSessionDto;

      const uploadPath = new URL(session.uploadUrl).pathname;

      const firstChunkRes = await head.agent
        .put(uploadPath)
        .set('Content-Type', 'application/octet-stream')
        .set('Content-Range', 'bytes 0-3/10')
        .send(Buffer.from('0123'))
        .expect(308);

      expect(firstChunkRes.headers['range']).toBe('bytes=0-3');

      const secondChunkRes = await head.agent
        .put(uploadPath)
        .set('Content-Type', 'application/octet-stream')
        .set('Content-Range', 'bytes 4-9/10')
        .send(Buffer.from('456789'))
        .expect(200);

      expect(typeof secondChunkRes.body.id).toBe('string');
      expect(secondChunkRes.body.size).toBe(10);

      const completed = (
        await head.agent
          .post(`/api/projects/${projectId}/attachments/upload-sessions/${session.sessionId}/complete`)
          .send({})
          .expect(201)
      ).body as AttachmentDto;

      expect(completed.sizeBytes).toBe(10);
      expect(completed.providerFileId).toBe(secondChunkRes.body.id);

      const downloaded = await head.agent
        .get(`/api/storage/dev-files/${completed.providerFileId}`)
        .buffer(true)
        .parse(parseBinaryResponse)
        .expect(200);

      expect((downloaded.body as Buffer).toString('utf8')).toBe('0123456789');
    });

    it('блокирует path traversal в relativePath, cross-user IDOR на complete и поддерживает отмену DELETE', async () => {
      // Path traversal в relativePath отклоняется с 400 VALIDATION.
      const traversalRes = await head.agent
        .post(`/api/projects/${projectId}/attachments/upload-sessions`)
        .send({
          fileName: 'evil.txt',
          mimeType: 'text/plain',
          sizeBytes: 5,
          relativePath: '../secret/evil.txt',
        })
        .expect(400);
      expect(traversalRes.body.code).toBe('VALIDATION');

      // Создаём валидную сессию от имени HEAD.
      const session = (
        await head.agent
          .post(`/api/projects/${projectId}/attachments/upload-sessions`)
          .send({
            fileName: 'private.txt',
            mimeType: 'text/plain',
            sizeBytes: 5,
          })
          .expect(201)
      ).body as ResumableUploadSessionDto;

      // Cross-user IDOR: другой участник проекта (MEMBER) не может завершить чужую сессию.
      const idorRes = await member.agent
        .post(`/api/projects/${projectId}/attachments/upload-sessions/${session.sessionId}/complete`)
        .send({})
        .expect(404);
      expect(idorRes.body.code).toBe('UPLOAD_SESSION_NOT_FOUND');

      // Отмена сессии через DELETE возвращает 204, после чего complete возвращает 404.
      await head.agent
        .delete(`/api/projects/${projectId}/attachments/upload-sessions/${session.sessionId}`)
        .expect(204);

      const afterAbortRes = await head.agent
        .post(`/api/projects/${projectId}/attachments/upload-sessions/${session.sessionId}/complete`)
        .send({})
        .expect(404);
      expect(afterAbortRes.body.code).toBe('UPLOAD_SESSION_NOT_FOUND');
    });

    it('удаляет загруженную папку целиком через DELETE /attachments/folder (HEAD — 204, MEMBER — 403)', async () => {
      const inboxItem = (
        await head.agent
          .post(`/api/projects/${projectId}/inbox`)
          .send({ title: 'Папка для удаления' })
          .expect(201)
      ).body as InboxItemDto;

      const uploadedIds: string[] = [];
      for (const relPath of ['Смена 2/Камера A/a1.txt', 'Смена 2/Звук/s1.txt']) {
        const fileName = relPath.split('/').pop()!;
        const session = (
          await head.agent
            .post(`/api/projects/${projectId}/attachments/upload-sessions`)
            .send({
              fileName,
              mimeType: 'text/plain',
              sizeBytes: 4,
              inboxItemId: inboxItem.id,
              relativePath: relPath,
            })
            .expect(201)
        ).body as ResumableUploadSessionDto;

        const uploadPath = new URL(session.uploadUrl).pathname;
        await head.agent
          .put(uploadPath)
          .set('Content-Type', 'application/octet-stream')
          .send(Buffer.from('test', 'utf8'))
          .expect(200);

        const att = (
          await head.agent
            .post(`/api/projects/${projectId}/attachments/upload-sessions/${session.sessionId}/complete`)
            .send({})
            .expect(201)
        ).body as AttachmentDto;
        uploadedIds.push(att.providerFileId);
      }

      // MEMBER не может удалить папку целиком.
      await member.agent
        .delete(`/api/projects/${projectId}/attachments/folder`)
        .query({ folderName: 'Смена 2', inboxItemId: inboxItem.id })
        .expect(403);

      // HEAD удаляет папку в 1 запрос.
      await head.agent
        .delete(`/api/projects/${projectId}/attachments/folder`)
        .query({ folderName: 'Смена 2', inboxItemId: inboxItem.id })
        .expect(204);

      const remaining = (
        await head.agent
          .get(`/api/projects/${projectId}/attachments`)
          .query({ inboxItemId: inboxItem.id })
          .expect(200)
      ).body as AttachmentDto[];
      expect(remaining).toHaveLength(0);

      for (const fileId of uploadedIds) {
        const res = await head.agent.get(`/api/storage/dev-files/${fileId}`);
        expect([403, 404]).toContain(res.status);
      }
    });
  });
});
