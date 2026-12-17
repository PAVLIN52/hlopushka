import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import {
  ALLOWED_GEMINI_MODELS,
  BoardDto,
  InboxItemDto,
  InboxSource,
  Stage,
  StorageProvider,
  StudioAiStatusDto,
  StudioRole,
  StudioTelegramStatusDto,
  TaskDto,
  TaskType,
  TelegramLinkCodeDto,
  TelegramUserStatusDto,
} from '@hlopushka/shared';

import { AppModule } from '../src/app.module';
import { APP_CONFIG, AppConfig, loadConfig } from '../src/config/app.config';
import { configureHttpApp } from '../src/config/http-app.config';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import {
  NoopTelegramClient,
  TELEGRAM_CLIENT,
} from '../src/infrastructure/telegram';

import {
  addToStudio,
  connect,
  createProject,
  createStudio,
  resetDatabase,
  signUp,
  TestUser,
} from './helpers/test-app';

describe('Telegram-бот (/add) и ИИ-разбор материалов (004)', () => {
  let app: INestApplication;
  let head: TestUser;
  let member: TestUser;
  let outsider: TestUser;
  let studioId: string;
  let projectId: string;
  let webhookSecret: string;
  let noopClient: NoopTelegramClient | null;

  const prevBotToken = process.env.TELEGRAM_BOT_TOKEN;
  const prevWebhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;

  beforeAll(async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'test-e2e-bot-token';
    process.env.TELEGRAM_WEBHOOK_SECRET = 'test-e2e-webhook-secret-0123456789abcdef';
    const noop = new NoopTelegramClient();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(TELEGRAM_CLIENT)
      .useValue(noop)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureHttpApp(app, loadConfig());
    await app.init();

    const config = app.get<AppConfig>(APP_CONFIG);
    webhookSecret = config.telegram?.webhookSecret ?? '';
    expect(webhookSecret).toBe('test-e2e-webhook-secret-0123456789abcdef');
    noopClient = noop;
  });

  afterAll(async () => {
    await app?.close();
    if (prevBotToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = prevBotToken;
    if (prevWebhookSecret === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET;
    else process.env.TELEGRAM_WEBHOOK_SECRET = prevWebhookSecret;
  });

  beforeEach(async () => {
    await resetDatabase(app);
    noopClient?.clear();

    head = await signUp(app, 'Аня');
    member = await signUp(app, 'Боря');
    outsider = await signUp(app, 'Чужой');

    studioId = await createStudio(head, 'Кадр');
    await addToStudio(head, studioId, member, StudioRole.MEMBER);

    projectId = await createProject(head, studioId, { title: 'Артленд' });
    await connect(head, projectId, member);
  });

  it('отклоняет webhook без корректного X-Telegram-Bot-Api-Secret-Token с кодом 403', async () => {
    const missingRes = await request(app.getHttpServer())
      .post('/api/telegram/webhook')
      .send({ update_id: 1 })
      .expect(403);
    expect(missingRes.body.code).toBe('TELEGRAM_WEBHOOK_FORBIDDEN');

    const wrongRes = await request(app.getHttpServer())
      .post('/api/telegram/webhook')
      .set('x-telegram-bot-api-secret-token', 'wrong-secret')
      .send({ update_id: 2 })
      .expect(403);
    expect(wrongRes.body.code).toBe('TELEGRAM_WEBHOOK_FORBIDDEN');
  });

  it('выполняет полный цикл: привязка аккаунта (/start), группы (/link), буфер, /add 2, сохранение и перевод в задачу', async () => {
    // 1. Статусы до привязки + проверка прав (MEMBER не может генерить код группы).
    const initialMe = (await head.agent.get('/api/telegram/me').expect(200))
      .body as TelegramUserStatusDto;
    expect(initialMe.linked).toBe(false);
    expect(initialMe.notificationsEnabled).toBe(true);

    const initialStudio = (await head.agent.get(`/api/studios/${studioId}/telegram`).expect(200))
      .body as StudioTelegramStatusDto;
    expect(initialStudio.chats).toHaveLength(0);
    expect(['gemini', 'heuristic']).toContain(initialStudio.aiProvider);

    await member.agent.post(`/api/studios/${studioId}/telegram/link-code`).expect(403);
    await outsider.agent.get(`/api/studios/${studioId}/telegram`).expect(403);

    // 2. Аня (HEAD) и Боря (MEMBER) привязывают свои Telegram-аккаунты по /start <code>.
    const headCode = (await head.agent.post('/api/telegram/me/link-code').expect(201))
      .body as TelegramLinkCodeDto;
    expect(headCode.command).toBe(`/start ${headCode.code}`);

    await request(app.getHttpServer())
      .post('/api/telegram/webhook')
      .set('x-telegram-bot-api-secret-token', webhookSecret)
      .send({
        update_id: 100,
        message: {
          message_id: 10,
          from: { id: 5001, first_name: 'Аня', username: 'anya_prod' },
          chat: { id: 5001, type: 'private' },
          text: `/start ${headCode.code}`,
        },
      })
      .expect(200);

    const linkedMe = (await head.agent.get('/api/telegram/me').expect(200))
      .body as TelegramUserStatusDto;
    expect(linkedMe.linked).toBe(true);
    expect(linkedMe.telegramUsername).toBe('anya_prod');

    // Переключение уведомлений работает.
    const updatedNotif = (
      await head.agent
        .patch('/api/telegram/me/notifications')
        .send({ enabled: false })
        .expect(200)
    ).body as TelegramUserStatusDto;
    expect(updatedNotif.notificationsEnabled).toBe(false);

    const memberCode = (await member.agent.post('/api/telegram/me/link-code').expect(201))
      .body as TelegramLinkCodeDto;
    await request(app.getHttpServer())
      .post('/api/telegram/webhook')
      .set('x-telegram-bot-api-secret-token', webhookSecret)
      .send({
        update_id: 101,
        message: {
          message_id: 11,
          from: { id: 5002, first_name: 'Боря', username: 'borya_edit' },
          chat: { id: 5002, type: 'private' },
          text: `/start ${memberCode.code}`,
        },
      })
      .expect(200);

    // 3. Аня привязывает групповой чат к студии командой /link <code>.
    const groupCode = (
      await head.agent.post(`/api/studios/${studioId}/telegram/link-code`).expect(201)
    ).body as TelegramLinkCodeDto;
    expect(groupCode.command).toBe(`/link ${groupCode.code}`);

    const groupChatId = -100777888;
    await request(app.getHttpServer())
      .post('/api/telegram/webhook')
      .set('x-telegram-bot-api-secret-token', webhookSecret)
      .send({
        update_id: 102,
        message: {
          message_id: 20,
          from: { id: 5001, first_name: 'Аня', username: 'anya_prod' },
          chat: { id: groupChatId, type: 'supergroup', title: 'Dreamovie Чат' },
          text: `/link ${groupCode.code}`,
        },
      })
      .expect(200);

    const studioAfterLink = (
      await head.agent.get(`/api/studios/${studioId}/telegram`).expect(200)
    ).body as StudioTelegramStatusDto;
    expect(studioAfterLink.chats).toHaveLength(1);
    expect(studioAfterLink.chats[0]?.title).toBe('Dreamovie Чат');

    // 4. Обычные сообщения в группе попадают в буфер (включая вложение).
    await request(app.getHttpServer())
      .post('/api/telegram/webhook')
      .set('x-telegram-bot-api-secret-token', webhookSecret)
      .send({
        update_id: 103,
        message: {
          message_id: 21,
          from: { id: 9001, first_name: 'Клиент' },
          chat: { id: groupChatId, type: 'supergroup', title: 'Dreamovie Чат' },
          text: 'По проекту Артленд нужно подтянуть цветокор в финале до 2026-12-25',
        },
      })
      .expect(200);

    await request(app.getHttpServer())
      .post('/api/telegram/webhook')
      .set('x-telegram-bot-api-secret-token', webhookSecret)
      .send({
        update_id: 104,
        message: {
          message_id: 22,
          from: { id: 9001, first_name: 'Клиент' },
          chat: { id: groupChatId, type: 'supergroup', title: 'Dreamovie Чат' },
          caption: 'Приложил LUT-референс',
          document: {
            file_id: 'tg-doc-lut-1',
            file_name: 'artland-lut.cube',
            mime_type: 'application/octet-stream',
            file_size: 4096,
          },
        },
      })
      .expect(200);

    // 5. Аня вызывает /add 2 в группе -> создаётся черновик в БД.
    await request(app.getHttpServer())
      .post('/api/telegram/webhook')
      .set('x-telegram-bot-api-secret-token', webhookSecret)
      .send({
        update_id: 105,
        message: {
          message_id: 23,
          from: { id: 5001, first_name: 'Аня' },
          chat: { id: groupChatId, type: 'supergroup', title: 'Dreamovie Чат' },
          text: '/add 2',
        },
      })
      .expect(200);

    const prisma = app.get(PrismaService);
    const drafts = await prisma.telegramPendingDraft.findMany({ where: { studioId } });
    expect(drafts).toHaveLength(1);
    const draft = drafts[0]!;
    expect(draft.suggestedProjectId).toBe(projectId);

    // 6. Аня жмёт inline-кнопку «Сразу в задачу» (tg:task:<draftId>).
    await request(app.getHttpServer())
      .post('/api/telegram/webhook')
      .set('x-telegram-bot-api-secret-token', webhookSecret)
      .send({
        update_id: 106,
        callback_query: {
          id: 'cb-task-1',
          from: { id: 5001, first_name: 'Аня' },
          message: {
            message_id: 99,
            chat: { id: groupChatId, type: 'supergroup', title: 'Dreamovie Чат' },
          },
          data: `tg:task:${draft.id}`,
        },
      })
      .expect(200);

    // Материал появился в «Пачке» с source=TELEGRAM, а файл прикрепился и перенёсся на задачу на доске.
    const inboxItems = (
      await head.agent.get(`/api/projects/${projectId}/inbox`).expect(200)
    ).body as InboxItemDto[];
    expect(inboxItems).toHaveLength(1);
    expect(inboxItems[0]?.source).toBe(InboxSource.TELEGRAM);
    expect(inboxItems[0]?.taskId).toBeTruthy();

    const board = (await head.agent.get(`/api/projects/${projectId}/board`).expect(200))
      .body as BoardDto;
    const todoTasks = board.columns.find((col) => col.stage === Stage.TODO)?.tasks ?? [];
    expect(todoTasks).toHaveLength(1);

    const taskAttachments = (
      await head.agent
        .get(`/api/projects/${projectId}/attachments`)
        .query({ taskId: inboxItems[0]!.taskId })
        .expect(200)
    ).body as Array<{ name: string }>;
    expect(taskAttachments.some((item) => item.name === 'artland-lut.cube')).toBe(true);

    // 7. Отвязка чата и личного аккаунта.
    const chatLinkId = studioAfterLink.chats[0]!.id;
    await member.agent
      .delete(`/api/studios/${studioId}/telegram/chats/${chatLinkId}`)
      .expect(403);
    await head.agent
      .delete(`/api/studios/${studioId}/telegram/chats/${chatLinkId}`)
      .expect(204);

    const studioAfterUnlink = (
      await head.agent.get(`/api/studios/${studioId}/telegram`).expect(200)
    ).body as StudioTelegramStatusDto;
    expect(studioAfterUnlink.chats).toHaveLength(0);

    await head.agent.delete('/api/telegram/me').expect(204);
    const unlinkedMe = (await head.agent.get('/api/telegram/me').expect(200))
      .body as TelegramUserStatusDto;
    expect(unlinkedMe.linked).toBe(false);
  });

  it('дополняет существующую задачу через webhook-цепочку tg:tpick → tg:ts → tg:tan и прикрепляет ссылку к taskId', async () => {
    // 1. Создаём существующую задачу в проекте «Артленд».
    const createTaskRes = await head.agent
      .post(`/api/projects/${projectId}/tasks`)
      .send({
        title: 'Монтаж ролика Артленд',
        description: 'Исходное описание задачи',
        type: TaskType.EDITING,
      })
      .expect(201);
    const existingTask = (createTaskRes.body as { task: TaskDto }).task;

    // 2. Привязываем Telegram-аккаунты руководителя и участника проекта.
    const headCode = (await head.agent.post('/api/telegram/me/link-code').expect(201))
      .body as TelegramLinkCodeDto;
    await request(app.getHttpServer())
      .post('/api/telegram/webhook')
      .set('x-telegram-bot-api-secret-token', webhookSecret)
      .send({
        update_id: 200,
        message: {
          message_id: 30,
          from: { id: 6001, first_name: 'Аня', username: 'anya_prod' },
          chat: { id: 6001, type: 'private' },
          text: `/start ${headCode.code}`,
        },
      })
      .expect(200);

    const memberCode = (await member.agent.post('/api/telegram/me/link-code').expect(201))
      .body as TelegramLinkCodeDto;
    await request(app.getHttpServer())
      .post('/api/telegram/webhook')
      .set('x-telegram-bot-api-secret-token', webhookSecret)
      .send({
        update_id: 201,
        message: {
          message_id: 31,
          from: { id: 6002, first_name: 'Боря', username: 'borya_edit' },
          chat: { id: 6002, type: 'private' },
          text: `/start ${memberCode.code}`,
        },
      })
      .expect(200);

    noopClient?.clear();

    // 3. Пересылаем сообщение клиента с текстом и ссылкой Google Диска в личку боту.
    const driveUrl = 'https://drive.google.com/drive/folders/e2e-append-123';
    await request(app.getHttpServer())
      .post('/api/telegram/webhook')
      .set('x-telegram-bot-api-secret-token', webhookSecret)
      .send({
        update_id: 202,
        message: {
          message_id: 32,
          from: { id: 6001, first_name: 'Аня' },
          chat: { id: 6001, type: 'private' },
          forward_sender_name: 'Клиент Олег',
          text: `По проекту Артленд докинул референсы для монтажа: ${driveUrl}`,
        },
      })
      .expect(200);

    const prisma = app.get(PrismaService);
    const drafts = await prisma.telegramPendingDraft.findMany({ where: { studioId } });
    expect(drafts).toHaveLength(1);
    const draft = drafts[0]!;
    expect(draft.suggestedProjectId).toBe(projectId);

    const draftButtons =
      noopClient?.sentMessages.at(-1)?.replyMarkup?.inline_keyboard.flat() ?? [];
    expect(draftButtons.map((b) => b.callback_data)).toContain(`tg:tpick:${draft.id}`);

    // 4. Нажимаем «📎 В существующую задачу» (tg:tpick:<draftId>).
    await request(app.getHttpServer())
      .post('/api/telegram/webhook')
      .set('x-telegram-bot-api-secret-token', webhookSecret)
      .send({
        update_id: 203,
        callback_query: {
          id: 'cb-e2e-tpick',
          from: { id: 6001, first_name: 'Аня' },
          message: { message_id: 40, chat: { id: 6001, type: 'private' } },
          data: `tg:tpick:${draft.id}`,
        },
      })
      .expect(200);

    const taskShort8 = existingTask.id.slice(0, 8);
    const taskPickerButtons =
      noopClient?.editedMessages.at(-1)?.replyMarkup?.inline_keyboard.flat() ?? [];
    for (const btn of taskPickerButtons) {
      expect(Buffer.byteLength(btn.callback_data, 'utf8')).toBeLessThanOrEqual(64);
    }
    expect(taskPickerButtons.map((b) => b.callback_data)).toContain(
      `tg:ts:${draft.id}:${taskShort8}`,
    );

    // 5. Выбираем задачу (tg:ts:<draftId>:<taskShort8>) -> экран подтверждения.
    await request(app.getHttpServer())
      .post('/api/telegram/webhook')
      .set('x-telegram-bot-api-secret-token', webhookSecret)
      .send({
        update_id: 204,
        callback_query: {
          id: 'cb-e2e-ts',
          from: { id: 6001, first_name: 'Аня' },
          message: { message_id: 40, chat: { id: 6001, type: 'private' } },
          data: `tg:ts:${draft.id}:${taskShort8}`,
        },
      })
      .expect(200);

    const confirmMsg = noopClient?.editedMessages.at(-1);
    expect(confirmMsg?.text).toContain('📎 Добавить в задачу');
    expect(confirmMsg?.text).toContain('Монтаж ролика Артленд');
    expect(confirmMsg?.text).toContain('🔗 Ссылок: 1');

    // 6. Подтверждаем «🔔 Добавить и уведомить» (tg:tan:<draftId>:<taskShort8>).
    await request(app.getHttpServer())
      .post('/api/telegram/webhook')
      .set('x-telegram-bot-api-secret-token', webhookSecret)
      .send({
        update_id: 205,
        callback_query: {
          id: 'cb-e2e-tan',
          from: { id: 6001, first_name: 'Аня' },
          message: { message_id: 40, chat: { id: 6001, type: 'private' } },
          data: `tg:tan:${draft.id}:${taskShort8}`,
        },
      })
      .expect(200);

    // Ждём завершения фоновой доставки Telegram-уведомления.
    await new Promise<void>((resolve) => setTimeout(resolve, 25));

    // Проверяем состояние БД: черновик удалён, InboxItem не создавался, Task.description дополнен.
    expect(await prisma.telegramPendingDraft.findUnique({ where: { id: draft.id } })).toBeNull();
    expect(await prisma.inboxItem.count({ where: { projectId } })).toBe(0);

    const updatedTask = await prisma.task.findUnique({ where: { id: existingTask.id } });
    expect(updatedTask).not.toBeNull();
    expect(updatedTask?.description).toContain('Исходное описание задачи');
    expect(updatedTask?.description).toContain('--- Дополнение из Telegram (');
    expect(updatedTask?.description).toContain('Клиент Олег) ---');
    expect(updatedTask?.description).toContain(driveUrl);
    expect(updatedTask?.version).toBeGreaterThan(existingTask.version);

    // Проверяем Attachment: привязан напрямую к taskId с inboxItemId === null.
    const attachments = await prisma.attachment.findMany({ where: { projectId } });
    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toMatchObject({
      projectId,
      taskId: existingTask.id,
      inboxItemId: null,
      provider: StorageProvider.EXTERNAL_LINK,
      name: 'Google Диск',
      webViewLink: driveUrl,
      uploadedById: head.id,
    });

    // Проверяем уведомление участнику проекта (Боря, tgId 6002).
    const memberNotif = noopClient?.sentMessages.find((msg) => msg.chatId === '6002');
    expect(memberNotif).toBeDefined();
    expect(memberNotif?.text).toContain('📎 Дополнение к задаче «Монтаж ролика Артленд»');
    expect(memberNotif?.text).toContain('🔗 Ссылок: 1');
  });

  describe('BYOK Gemini API-ключ студии (/api/studios/:studioId/ai)', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('возвращает heuristic по умолчанию, проверяет права (HEAD/MEMBER/outsider), шифрует ключ в БД и удаляет идемпотентно', async () => {
      // 1. По умолчанию без ключа и серверного fallback — heuristic; чужак получает 403.
      await outsider.agent.get(`/api/studios/${studioId}/ai`).expect(403);
      await head.agent.get('/api/studios/not-a-uuid/ai').expect(404);

      const memberStatus = (
        await member.agent.get(`/api/studios/${studioId}/ai`).expect(200)
      ).body as StudioAiStatusDto;
      expect(memberStatus).toEqual({
        connected: false,
        mode: 'heuristic',
        model: 'local-heuristic',
        keyHint: null,
        connectedAt: null,
        availableModels: [...ALLOWED_GEMINI_MODELS],
      });

      // 2. MEMBER не может сохранять или удалять ключ.
      await member.agent
        .put(`/api/studios/${studioId}/ai`)
        .send({ apiKey: 'AIzaSyMemberForbiddenKey1234' })
        .expect(403);
      await member.agent.delete(`/api/studios/${studioId}/ai`).expect(403);

      // 3. Недопустимая модель из-за строгого allowlist отклоняется с 400.
      await head.agent
        .put(`/api/studios/${studioId}/ai`)
        .send({ apiKey: 'AIzaSyBadModelTestKey1234', model: '../evil-model' })
        .expect(400);

      // 4. Невалидный ключ (Gemini отвечает 403) -> 400 AI_KEY_INVALID без утечки ключа.
      const invalidKey = 'AIzaSyRejectedGeminiKey0000';
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: false,
        status: 403,
      } as Response);

      const invalidRes = await head.agent
        .put(`/api/studios/${studioId}/ai`)
        .send({ apiKey: invalidKey, model: 'gemini-3-flash-preview' })
        .expect(400);
      expect(invalidRes.body.code).toBe('AI_KEY_INVALID');
      expect(JSON.stringify(invalidRes.body)).not.toContain(invalidKey);

      const prisma = app.get(PrismaService);
      expect(await prisma.studioAiConnection.findUnique({ where: { studioId } })).toBeNull();

      // 5. Валидный ключ (Gemini отвечает 200) -> сохраняется зашифрованным, отдаётся маска ...9876.
      const validKey = 'AIzaSyStudioValidSecret9876';
      fetchSpy.mockClear();
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        status: 200,
      } as Response);

      const savedRes = await head.agent
        .put(`/api/studios/${studioId}/ai`)
        .send({ apiKey: validKey, model: 'gemini-3-flash-preview' })
        .expect(200);
      const savedStatus = savedRes.body as StudioAiStatusDto;

      expect(savedStatus).toMatchObject({
        connected: true,
        mode: 'studio_key',
        model: 'gemini-3-flash-preview',
        keyHint: '...9876',
        availableModels: [...ALLOWED_GEMINI_MODELS],
      });
      expect(savedStatus.connectedAt).toBeTruthy();
      expect(JSON.stringify(savedRes.body)).not.toContain(validKey);

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = fetchSpy.mock.calls[0]!;
      expect(String(calledUrl)).toContain('/v1beta/models/gemini-3-flash-preview');
      expect(String(calledUrl)).not.toContain(validKey);
      expect(calledInit?.headers).toEqual({ 'x-goog-api-key': validKey });

      const dbRow = await prisma.studioAiConnection.findUnique({ where: { studioId } });
      expect(dbRow).not.toBeNull();
      expect(dbRow?.encryptedApiKey).toMatch(/^v2:/);
      expect(dbRow?.encryptedApiKey).not.toBe(validKey);
      expect(dbRow?.encryptedApiKey).not.toContain(validKey);
      expect(dbRow?.keyHint).toBe('...9876');
      expect(dbRow?.model).toBe('gemini-3-flash-preview');

      // Статус Telegram-интеграции студии сразу отражает подключённый Gemini.
      const telegramStatusWithKey = (
        await head.agent.get(`/api/studios/${studioId}/telegram`).expect(200)
      ).body as StudioTelegramStatusDto;
      expect(telegramStatusWithKey.aiProvider).toBe('gemini');
      expect(telegramStatusWithKey.aiModel).toBe('gemini-3-flash-preview');

      // 6. DELETE 204 сбрасывает обратно на heuristic и идемпотентен.
      await head.agent.delete(`/api/studios/${studioId}/ai`).expect(204);
      await head.agent.delete(`/api/studios/${studioId}/ai`).expect(204);

      const afterDeleteStatus = (
        await head.agent.get(`/api/studios/${studioId}/ai`).expect(200)
      ).body as StudioAiStatusDto;
      expect(afterDeleteStatus.connected).toBe(false);
      expect(afterDeleteStatus.mode).toBe('heuristic');
      expect(afterDeleteStatus.model).toBe('local-heuristic');
      expect(afterDeleteStatus.keyHint).toBeNull();

      const telegramStatusAfterDelete = (
        await head.agent.get(`/api/studios/${studioId}/telegram`).expect(200)
      ).body as StudioTelegramStatusDto;
      expect(telegramStatusAfterDelete.aiProvider).toBe('heuristic');
      expect(telegramStatusAfterDelete.aiModel).toBe('local-heuristic');
    });
  });
});
