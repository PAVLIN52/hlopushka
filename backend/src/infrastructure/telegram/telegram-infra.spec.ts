import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Test } from '@nestjs/testing';

import { CustomException, ErrorCodes } from '@/core/exceptions';
import { AppLogger, LogLevel } from '@/core/patterns/singleton';

import { APP_CONFIG, AppConfig, loadConfig } from '@/config/app.config';

import { HttpTelegramClient, IHttpTelegramClientConfig } from './http-telegram.client';
import { NoopTelegramClient } from './noop-telegram.client';
import { ITelegramClient, TELEGRAM_CLIENT } from './telegram-client.interface';
import { TelegramInfraModule } from './telegram-infra.module';

const SECRET_BOT_TOKEN = '123456789:SUPER_SECRET_TELEGRAM_TOKEN_XYZ';

const VALID_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: 'postgresql://hlopushka:hlopushka@localhost:5432/hlopushka',
  JWT_ACCESS_SECRET: 'access-secret-for-unit-tests-0123456789',
  JWT_REFRESH_SECRET: 'refresh-secret-for-unit-tests-0123456789',
};

function createTelegramConfig(
  overrides: Partial<IHttpTelegramClientConfig> = {},
): IHttpTelegramClientConfig {
  return {
    botToken: SECRET_BOT_TOKEN,
    botUsername: null,
    webhookSecret: 'webhook-secret-for-unit-tests-0123456789',
    apiBaseUrl: 'https://api.telegram.org',
    pollingEnabled: false,
    ...overrides,
  };
}

function createJsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    body: null,
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  } as unknown as Response;
}

function createBinaryResponse(
  data: Buffer,
  status = 200,
  headersInit: Record<string, string> = {},
): Response {
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      if (copy.byteLength > 0) {
        controller.enqueue(copy);
      }
      controller.close();
    },
  });

  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headersInit),
    body: stream,
    json: async () => {
      throw new Error('Not JSON');
    },
    arrayBuffer: async () => copy.buffer,
  } as unknown as Response;
}

describe('HttpTelegramClient', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock<Promise<Response>, [string | URL, RequestInit?]>;
  let logEntries: Array<{ line: string; level: LogLevel }>;

  const getFetchCall = (index: number): [string | URL, RequestInit | undefined] => {
    const call = fetchMock.mock.calls[index];
    if (!call) {
      throw new Error(`Ожидался вызов fetch[${index}]`);
    }
    return [call[0], call[1]];
  };

  beforeEach(() => {
    fetchMock = jest.fn<Promise<Response>, [string | URL, RequestInit?]>();
    global.fetch = fetchMock as unknown as typeof fetch;

    logEntries = [];
    AppLogger.getInstance().setSink((line, level) => {
      logEntries.push({ line, level });
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    AppLogger.getInstance().setSink(null);
  });

  it('возвращает isConfigured() === true и отправляет sendMessage с reply и клавиатурой', async () => {
    fetchMock.mockResolvedValueOnce(
      createJsonResponse({ ok: true, result: { message_id: 42 } }),
    );
    const client = new HttpTelegramClient(createTelegramConfig());

    expect(client.isConfigured()).toBe(true);

    const result = await client.sendMessage({
      chatId: BigInt(-10099887766),
      text: 'Создан черновик задачи',
      replyToMessageId: 17,
      replyMarkup: {
        inline_keyboard: [[{ text: 'Подтвердить', callback_data: 'draft:confirm:1' }]],
      },
    });

    expect(result).toEqual({ messageId: 42 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = getFetchCall(0);
    expect(url).toBe(`https://api.telegram.org/bot${SECRET_BOT_TOKEN}/sendMessage`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({
      chat_id: '-10099887766',
      text: 'Создан черновик задачи',
      reply_to_message_id: 17,
      reply_markup: {
        inline_keyboard: [[{ text: 'Подтвердить', callback_data: 'draft:confirm:1' }]],
      },
    });
  });

  it('редактирует сообщение через editMessageText и безопасно игнорирует "message is not modified"', async () => {
    fetchMock
      .mockResolvedValueOnce(createJsonResponse({ ok: true, result: { message_id: 10 } }))
      .mockResolvedValueOnce(
        createJsonResponse(
          {
            ok: false,
            error_code: 400,
            description: 'Bad Request: message is not modified: specified new message content is the same',
          },
          400,
        ),
      );

    const client = new HttpTelegramClient(createTelegramConfig());

    await client.editMessageText({
      chatId: 555,
      messageId: 10,
      text: 'Обновлённый текст',
    });

    await expect(
      client.editMessageText({
        chatId: 555,
        messageId: 10,
        text: 'Обновлённый текст',
      }),
    ).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = getFetchCall(0);
    expect(url).toBe(`https://api.telegram.org/bot${SECRET_BOT_TOKEN}/editMessageText`);
    expect(JSON.parse(String(init?.body))).toEqual({
      chat_id: '555',
      message_id: 10,
      text: 'Обновлённый текст',
    });
  });

  it('отправляет answerCallbackQuery с текстом и без текста', async () => {
    fetchMock
      .mockResolvedValueOnce(createJsonResponse({ ok: true, result: true }))
      .mockResolvedValueOnce(createJsonResponse({ ok: true, result: true }));

    const client = new HttpTelegramClient(createTelegramConfig());

    await client.answerCallbackQuery('cbq-1', 'Готово');
    await client.answerCallbackQuery('cbq-2');

    expect(JSON.parse(String(getFetchCall(0)[1]?.body))).toEqual({
      callback_query_id: 'cbq-1',
      text: 'Готово',
    });
    expect(JSON.parse(String(getFetchCall(1)[1]?.body))).toEqual({
      callback_query_id: 'cbq-2',
    });
  });

  it('кэширует getBotUsername из getMe и сбрасывает кэш в dispose()', async () => {
    fetchMock
      .mockResolvedValueOnce(
        createJsonResponse({ ok: true, result: { id: 1, username: 'hlopushka_bot' } }),
      )
      .mockResolvedValueOnce(
        createJsonResponse({ ok: true, result: { id: 1, username: 'hlopushka_v2_bot' } }),
      );

    const client = new HttpTelegramClient(createTelegramConfig({ botUsername: null }));

    expect(await client.getBotUsername()).toBe('hlopushka_bot');
    expect(await client.getBotUsername()).toBe('hlopushka_bot');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    client.dispose();

    expect(await client.getBotUsername()).toBe('hlopushka_v2_bot');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('возвращает botUsername из конфигурации без HTTP-запроса getMe', async () => {
    const client = new HttpTelegramClient(
      createTelegramConfig({ botUsername: 'configured_studio_bot' }),
    );

    expect(await client.getBotUsername()).toBe('configured_studio_bot');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('получает апдейты через getUpdates с offset, timeout и AbortSignal', async () => {
    const updates = [
      {
        update_id: 1001,
        message: {
          message_id: 5,
          chat: { id: 777, type: 'private' as const },
          text: '/start',
        },
      },
    ];
    fetchMock.mockResolvedValueOnce(createJsonResponse({ ok: true, result: updates }));

    const client = new HttpTelegramClient(createTelegramConfig());
    const controller = new AbortController();

    const result = await client.getUpdates(1000, 15, controller.signal);

    expect(result).toEqual(updates);
    const [url, init] = getFetchCall(0);
    expect(url).toBe(`https://api.telegram.org/bot${SECRET_BOT_TOKEN}/getUpdates`);
    expect(init?.signal).toBeDefined();
    expect(init?.signal?.aborted).toBe(false);
    controller.abort();
    expect(init?.signal?.aborted).toBe(true);
    expect(JSON.parse(String(init?.body))).toEqual({
      offset: 1000,
      timeout: 15,
      allowed_updates: ['message', 'callback_query'],
    });
  });

  it('скачивает файл по HTTP через getFile и поддерживает пользовательский TELEGRAM_API_BASE_URL', async () => {
    const payloadBytes = Buffer.from('video-frame-bytes', 'utf8');
    fetchMock
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          result: {
            file_id: 'AgACAgIAAxk',
            file_path: 'videos/take_01.mp4',
            file_size: payloadBytes.length,
          },
        }),
      )
      .mockResolvedValueOnce(createBinaryResponse(payloadBytes));

    const client = new HttpTelegramClient(
      createTelegramConfig({ apiBaseUrl: 'http://telegram-bot-api:8081/' }),
    );

    const downloaded = await client.downloadFile('AgACAgIAAxk');

    expect(downloaded.buffer.equals(payloadBytes)).toBe(true);
    expect(downloaded.sizeBytes).toBe(payloadBytes.length);

    expect(getFetchCall(0)[0]).toBe(
      `http://telegram-bot-api:8081/bot${SECRET_BOT_TOKEN}/getFile`,
    );
    expect(getFetchCall(1)[0]).toBe(
      `http://telegram-bot-api:8081/file/bot${SECRET_BOT_TOKEN}/videos/take_01.mp4`,
    );
  });

  it('читает локальный файл напрямую с диска ТОЛЬКО при настроенном localDataDir внутри каталога', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'hlopushka-tg-'));
    const localFilePath = join(tempDir, 'big-video.mov');
    const localContent = Buffer.from('local-bot-api-2gb-stream-sample', 'utf8');

    try {
      await writeFile(localFilePath, localContent);
      fetchMock.mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          result: {
            file_id: 'LOCAL_FILE_1',
            file_path: localFilePath,
            file_size: localContent.length,
          },
        }),
      );

      const client = new HttpTelegramClient(
        createTelegramConfig({
          apiBaseUrl: 'http://telegram-bot-api:8081',
          localDataDir: tempDir,
        }),
      );

      const downloaded = await client.downloadFile('LOCAL_FILE_1');

      expect(downloaded.buffer.equals(localContent)).toBe(true);
      expect(downloaded.sizeBytes).toBe(localContent.length);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('НИКОГДА не читает локальный файл с диска, если localDataDir не настроен (защита #16)', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'hlopushka-tg-no-local-'));
    const secretFilePath = join(tempDir, 'secret.txt');
    const secretContent = Buffer.from('LOCAL_DISK_SECRET_SHOULD_NOT_BE_READ', 'utf8');
    const httpBytes = Buffer.from('http-downloaded-bytes', 'utf8');

    try {
      await writeFile(secretFilePath, secretContent);
      fetchMock
        .mockResolvedValueOnce(
          createJsonResponse({
            ok: true,
            result: {
              file_id: 'CLOUD_TRAVERSAL_1',
              file_path: secretFilePath,
              file_size: httpBytes.length,
            },
          }),
        )
        .mockResolvedValueOnce(createBinaryResponse(httpBytes));

      const client = new HttpTelegramClient(createTelegramConfig({ localDataDir: null }));
      const downloaded = await client.downloadFile('CLOUD_TRAVERSAL_1');

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(downloaded.buffer.equals(httpBytes)).toBe(true);
      expect(downloaded.buffer.toString('utf8')).not.toContain('LOCAL_DISK_SECRET');
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('отклоняет выход за пределы localDataDir (path traversal и symlink escape)', async () => {
    const allowedDir = await mkdtemp(join(tmpdir(), 'hlopushka-tg-allowed-'));
    const outsideDir = await mkdtemp(join(tmpdir(), 'hlopushka-tg-outside-'));
    const outsideFile = join(outsideDir, 'secret.env');
    const escapeSymlink = join(allowedDir, 'escape-link.txt');

    try {
      await writeFile(outsideFile, 'SECRET=1', 'utf8');
      await symlink(outsideFile, escapeSymlink);

      const client = new HttpTelegramClient(
        createTelegramConfig({
          apiBaseUrl: 'http://telegram-bot-api:8081',
          localDataDir: allowedDir,
        }),
      );

      // Прямой путь вне localDataDir.
      fetchMock.mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          result: { file_id: 'OUTSIDE', file_path: outsideFile, file_size: 8 },
        }),
      );
      await expect(client.downloadFile('OUTSIDE')).rejects.toThrow(CustomException);

      // Симлинк внутри localDataDir, указывающий наружу.
      fetchMock.mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          result: { file_id: 'SYMLINK', file_path: escapeSymlink, file_size: 8 },
        }),
      );
      await expect(client.downloadFile('SYMLINK')).rejects.toThrow(CustomException);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await rm(allowedDir, { recursive: true, force: true });
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('отклоняет файлы превышающие maxBytes по getFile.file_size, Content-Length и при потоковом чтении', async () => {
    const client = new HttpTelegramClient(createTelegramConfig());

    // 1. Превышение по метаданным getFile.file_size (HTTP-скачивание не вызывается).
    fetchMock.mockResolvedValueOnce(
      createJsonResponse({
        ok: true,
        result: { file_id: 'BIG_META', file_path: 'docs/big.bin', file_size: 1024 },
      }),
    );
    await expect(client.downloadFile('BIG_META', { maxBytes: 100 })).rejects.toMatchObject({
      code: ErrorCodes.FILE_TOO_LARGE,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 2. Превышение по заголовку Content-Length.
    fetchMock
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          result: { file_id: 'BIG_HDR', file_path: 'docs/big.bin' },
        }),
      )
      .mockResolvedValueOnce(
        createBinaryResponse(Buffer.alloc(16), 200, { 'content-length': '2048' }),
      );
    await expect(client.downloadFile('BIG_HDR', { maxBytes: 100 })).rejects.toMatchObject({
      code: ErrorCodes.FILE_TOO_LARGE,
    });

    // 3. Превышение во время потокового чтения чанков без Content-Length.
    let cancelCalled = false;
    let chunksProduced = 0;
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksProduced += 1;
        controller.enqueue(new Uint8Array(60));
      },
      cancel() {
        cancelCalled = true;
      },
    });
    fetchMock
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          result: { file_id: 'BIG_STREAM', file_path: 'docs/stream.bin' },
        }),
      )
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        body: oversizedStream,
      } as unknown as Response);
    await expect(client.downloadFile('BIG_STREAM', { maxBytes: 100 })).rejects.toMatchObject({
      code: ErrorCodes.FILE_TOO_LARGE,
    });
    expect(cancelCalled).toBe(true);
    expect(chunksProduced).toBeLessThanOrEqual(3);
  });

  it('прикрепляет таймаут AbortSignal по умолчанию в requestApi', async () => {
    fetchMock.mockResolvedValueOnce(createJsonResponse({ ok: true, result: { message_id: 7 } }));
    const client = new HttpTelegramClient(createTelegramConfig());

    await client.sendMessage({ chatId: 123, text: 'Проверка сигнала' });

    const [, init] = getFetchCall(0);
    expect(init?.signal).toBeDefined();
    expect(init?.signal?.aborted).toBe(false);
  });

  it('не раскрывает botToken в CustomException и логах при HTTP 401 и HTTP 500', async () => {
    fetchMock
      .mockResolvedValueOnce(
        createJsonResponse(
          {
            ok: false,
            error_code: 401,
            description: `Unauthorized for token ${SECRET_BOT_TOKEN}`,
          },
          401,
        ),
      )
      .mockResolvedValueOnce(createJsonResponse({ ok: false, description: 'Internal error' }, 500))
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          result: { file_id: 'file-500', file_path: 'docs/script.pdf' },
        }),
      )
      .mockResolvedValueOnce(createBinaryResponse(Buffer.alloc(0), 500));

    const client = new HttpTelegramClient(createTelegramConfig());

    const assertNoTokenLeak = async (action: () => Promise<unknown>): Promise<void> => {
      let caught: unknown;
      try {
        await action();
      } catch (error: unknown) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(CustomException);
      const custom = caught as CustomException;
      expect(custom.code).toBe(ErrorCodes.INTERNAL);
      expect(custom.message).toBe('Ошибка Telegram Bot API');
      expect(custom.message).not.toContain(SECRET_BOT_TOKEN);
      expect(JSON.stringify(custom.value)).not.toContain(SECRET_BOT_TOKEN);
    };

    await assertNoTokenLeak(() => client.sendMessage({ chatId: 1, text: 'Привет' }));
    await assertNoTokenLeak(() => client.getBotUsername());
    await assertNoTokenLeak(() => client.downloadFile('file-500'));

    expect(logEntries.length).toBeGreaterThan(0);
    for (const entry of logEntries) {
      expect(entry.line).not.toContain(SECRET_BOT_TOKEN);
    }
  });
});

describe('NoopTelegramClient', () => {
  let logEntries: Array<{ line: string; level: LogLevel }>;

  beforeEach(() => {
    logEntries = [];
    AppLogger.getInstance().setSink((line, level) => {
      logEntries.push({ line, level });
    });
  });

  afterEach(() => {
    AppLogger.getInstance().setSink(null);
  });

  it('записывает сообщения, редактирования и callback-ответы, возвращает тестовый файл и очищается в dispose()', async () => {
    const client = new NoopTelegramClient();

    expect(client.isConfigured()).toBe(false);
    expect(await client.getBotUsername()).toBeNull();
    expect(await client.getUpdates(0, 10)).toEqual([]);

    const sent = await client.sendMessage({
      chatId: BigInt(123456),
      text: 'Тест уведомления',
      replyToMessageId: 3,
      replyMarkup: {
        inline_keyboard: [[{ text: 'ОК', callback_data: 'ok' }]],
      },
    });
    expect(sent).toEqual({ messageId: 1 });

    await client.editMessageText({
      chatId: 123456,
      messageId: sent.messageId,
      text: 'Обновлённое уведомление',
    });

    await client.answerCallbackQuery('cb-42', 'Принято');

    const file = await client.downloadFile('doc_123');
    expect(file.buffer.toString('utf8')).toBe('telegram-file:doc_123');
    expect(file.sizeBytes).toBe(Buffer.byteLength('telegram-file:doc_123', 'utf8'));

    expect(client.sentMessages).toEqual([
      {
        messageId: 1,
        chatId: '123456',
        text: 'Тест уведомления',
        replyToMessageId: 3,
        replyMarkup: {
          inline_keyboard: [[{ text: 'ОК', callback_data: 'ok' }]],
        },
      },
    ]);
    expect(client.editedMessages).toEqual([
      {
        chatId: '123456',
        messageId: 1,
        text: 'Обновлённое уведомление',
      },
    ]);
    expect(client.answeredCallbacks).toEqual([
      {
        callbackQueryId: 'cb-42',
        text: 'Принято',
      },
    ]);
    expect(logEntries.length).toBeGreaterThanOrEqual(4);

    client.dispose();

    expect(client.sentMessages).toEqual([]);
    expect(client.editedMessages).toEqual([]);
    expect(client.answeredCallbacks).toEqual([]);

    const nextSent = await client.sendMessage({ chatId: '7', text: 'После сброса' });
    expect(nextSent).toEqual({ messageId: 1 });
  });
});

describe('TelegramInfraModule', () => {
  it('предоставляет NoopTelegramClient при отсутствии TELEGRAM_BOT_TOKEN и вызывает dispose() при остановке', async () => {
    const config: AppConfig = loadConfig(VALID_ENV);
    const moduleRef = await Test.createTestingModule({
      imports: [TelegramInfraModule],
    })
      .overrideProvider(APP_CONFIG)
      .useValue(config)
      .compile();

    const client = moduleRef.get<ITelegramClient>(TELEGRAM_CLIENT);
    expect(client).toBeInstanceOf(NoopTelegramClient);
    expect(client.isConfigured()).toBe(false);

    const disposeSpy = jest.spyOn(client, 'dispose');
    await moduleRef.close();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });

  it('предоставляет HttpTelegramClient при заданном TELEGRAM_BOT_TOKEN и вызывает dispose() при остановке', async () => {
    const config: AppConfig = loadConfig({
      ...VALID_ENV,
      TELEGRAM_BOT_TOKEN: SECRET_BOT_TOKEN,
      TELEGRAM_API_BASE_URL: 'http://telegram-bot-api:8081',
    });
    const moduleRef = await Test.createTestingModule({
      imports: [TelegramInfraModule],
    })
      .overrideProvider(APP_CONFIG)
      .useValue(config)
      .compile();

    const client = moduleRef.get<ITelegramClient>(TELEGRAM_CLIENT);
    expect(client).toBeInstanceOf(HttpTelegramClient);
    expect(client.isConfigured()).toBe(true);

    const disposeSpy = jest.spyOn(client, 'dispose');
    await moduleRef.close();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });
});
