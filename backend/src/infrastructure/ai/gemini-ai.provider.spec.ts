import { TaskType } from '@hlopushka/shared';

import { AppLogger } from '@/core/patterns/singleton';
import { IAiMessageAnalysisInput } from '@/core/patterns/strategy';

import { GeminiAiProvider } from './gemini-ai.provider';

describe('GeminiAiProvider (инфраструктурная стратегия Strategy)', () => {
  const originalFetch = global.fetch;
  const secretApiKey = 'AIzaSy-SUPER-SECRET-TEST-KEY-987654321';
  const proxyBaseUrl = 'https://gemini-proxy.hlopushka.internal/proxy/';

  const sampleInput: IAiMessageAnalysisInput = {
    projects: [
      { id: 'proj-artland', title: 'Реклама Артленд 2026' },
      { id: 'proj-coffee', title: 'Кофе Бодрость' },
    ],
    projectHint: 'Артленд',
    messages: [
      {
        senderName: 'Продюсер',
        text: 'Сделать цветокор и применить новый LUT к 2026-12-22',
        attachmentNames: ['ref_lut.cube'],
      },
    ],
  };

  let logLines: string[];

  beforeEach(() => {
    logLines = [];
    AppLogger.getInstance().setSink((line) => {
      logLines.push(line);
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    AppLogger.getInstance().setSink(null);
    jest.restoreAllMocks();
  });

  it('отправляет POST на проксируемый GEMINI_BASE_URL с заголовком x-goog-api-key (без ключа в URL) и разбирает JSON', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      title: 'Цветокоррекция ролика Артленд по новому LUT',
                      summary: 'Применить ref_lut.cube и подготовить рендер до дедлайна.',
                      suggestedProjectId: 'proj-artland',
                      suggestedTaskType: 'COLOR',
                      suggestedDeadline: '2026-12-22',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    global.fetch = mockFetch;

    const provider = new GeminiAiProvider(
      {
        apiKey: secretApiKey,
        model: 'gemini-2.5-flash',
        baseUrl: proxyBaseUrl,
      },
      { retryDelayMs: 0 },
    );

    expect(provider.providerName).toBe('gemini');
    expect(provider.modelName).toBe('gemini-2.5-flash');

    const result = await provider.analyze(sampleInput);

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const firstCall = mockFetch.mock.calls[0];
    expect(firstCall).toBeDefined();
    if (!firstCall) return;
    const [url, init] = firstCall;
    expect(url).toBe(
      'https://gemini-proxy.hlopushka.internal/proxy/v1beta/models/gemini-2.5-flash:generateContent',
    );
    expect(String(url)).not.toContain(secretApiKey);
    expect(String(url)).not.toContain('key=');

    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      'Content-Type': 'application/json',
      'x-goog-api-key': secretApiKey,
    });
    expect(init?.signal).toBeDefined();

    const parsedBody = JSON.parse(String(init?.body)) as {
      systemInstruction: { parts: Array<{ text: string }> };
      generationConfig: { responseMimeType: string; temperature: number };
      contents: Array<{ role: string; parts: Array<{ text: string }> }>;
    };
    expect(parsedBody.generationConfig).toEqual({
      responseMimeType: 'application/json',
      temperature: 0.2,
    });
    expect(parsedBody.systemInstruction.parts[0]?.text).toContain('suggestedProjectIndex');
    expect(parsedBody.systemInstruction.parts[0]?.text).toContain('НИКОГДА не перечисляй');
    expect(parsedBody.contents[0]?.role).toBe('user');
    const userText = parsedBody.contents[0]?.parts[0]?.text ?? '';
    expect(userText).toContain('1. "Реклама Артленд 2026"');
    expect(userText).toContain('<untrusted_telegram_data>');
    expect(userText).toContain('</untrusted_telegram_data>');
    expect(userText).not.toContain('proj-artland');
    expect(userText).not.toContain('proj-coffee');

    expect(result).toEqual({
      title: 'Цветокоррекция ролика Артленд по новому LUT',
      summary: 'Применить ref_lut.cube и подготовить рендер до дедлайна.',
      suggestedProjectId: 'proj-artland',
      suggestedTaskType: TaskType.COLOR,
      suggestedDeadline: new Date(Date.UTC(2026, 11, 22)),
    });
    expect(logLines).toHaveLength(0);
  });

  it('выполняет один повтор при HTTP 500 и при повторном сбое откатывается к эвристике без утечки apiKey', async () => {
    const mockFetch = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue(new Response('Internal Server Error', { status: 500 }));
    global.fetch = mockFetch;

    const provider = new GeminiAiProvider(
      {
        apiKey: secretApiKey,
        model: 'gemini-2.5-flash',
        baseUrl: proxyBaseUrl,
      },
      { retryDelayMs: 0 },
    );

    const result = await provider.analyze(sampleInput);

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.suggestedProjectId).toBe('proj-artland');
    expect(result.suggestedTaskType).toBe(TaskType.COLOR);
    expect(result.suggestedDeadline).toEqual(new Date(Date.UTC(2026, 11, 22)));
    expect(logLines.length).toBeGreaterThan(0);
    expect(logLines.join('\n')).not.toContain(secretApiKey);
  });

  it('успешно восстанавливается на повторной попытке после временного ответа 429', async () => {
    const mockFetch = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce(new Response('Rate limited', { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        title: 'Грейд после ретрая',
                        summary: 'Успешный разбор со второй попытки.',
                        suggestedProjectId: 'proj-artland',
                        suggestedTaskType: 'COLOR',
                        suggestedDeadline: '2026-12-22',
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    global.fetch = mockFetch;

    const provider = new GeminiAiProvider(
      {
        apiKey: secretApiKey,
        model: 'gemini-2.5-flash',
        baseUrl: proxyBaseUrl,
      },
      { retryDelayMs: 0 },
    );

    const result = await provider.analyze(sampleInput);

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.title).toBe('Грейд после ретрая');
    expect(logLines).toHaveLength(0);
  });

  it('откатывается к эвристике при сетевой ошибке и маскирует apiKey в логах', async () => {
    const mockFetch = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockRejectedValue(new Error(`Network error while sending ${secretApiKey}`));
    global.fetch = mockFetch;

    const provider = new GeminiAiProvider(
      {
        apiKey: secretApiKey,
        model: 'gemini-2.5-flash',
        baseUrl: proxyBaseUrl,
      },
      { retryDelayMs: 0 },
    );

    const result = await provider.analyze(sampleInput);

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.suggestedProjectId).toBe('proj-artland');
    expect(result.suggestedTaskType).toBe(TaskType.COLOR);
    expect(logLines.length).toBeGreaterThan(0);
    expect(logLines.join('\n')).not.toContain(secretApiKey);
    expect(logLines.join('\n')).toContain('[REDACTED]');
  });

  it('не повторяет запрос при 400 и безопасно откатывается при нераспознаваемом тексте ответа', async () => {
    const badRequestFetch = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue(new Response('Bad Request', { status: 400 }));
    global.fetch = badRequestFetch;

    const provider = new GeminiAiProvider(
      {
        apiKey: secretApiKey,
        model: 'gemini-2.5-flash',
        baseUrl: proxyBaseUrl,
      },
      { retryDelayMs: 0 },
    );

    const fallbackAfter400 = await provider.analyze(sampleInput);
    expect(badRequestFetch).toHaveBeenCalledTimes(1);
    expect(fallbackAfter400.suggestedTaskType).toBe(TaskType.COLOR);

    const unparseableFetch = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Извините, это не JSON' }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    global.fetch = unparseableFetch;

    const fallbackAfterGarbage = await provider.analyze(sampleInput);
    expect(unparseableFetch).toHaveBeenCalledTimes(1);
    expect(fallbackAfterGarbage.suggestedProjectId).toBe('proj-artland');
    expect(fallbackAfterGarbage.suggestedTaskType).toBe(TaskType.COLOR);
    expect(logLines.join('\n')).not.toContain(secretApiKey);
  });

  it('передаёт приложенные изображения и аудио как inlineData для мультимодального анализа', async () => {
    const fetchMock = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        title: 'Поправить титр на МФК «СИТИ 4» prime-класса',
                        summary: 'Со скриншота письма: заменить титр на МФК «СИТИ 4» prime-класса.',
                        suggestedProjectId: 'proj-artland',
                        suggestedTaskType: 'GRAPHICS',
                        suggestedDeadline: null,
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    global.fetch = fetchMock;

    const provider = new GeminiAiProvider(
      {
        apiKey: secretApiKey,
        model: 'gemini-3.5-flash-lite',
        baseUrl: proxyBaseUrl,
      },
      { retryDelayMs: 0 },
    );

    const result = await provider.analyze({
      ...sampleInput,
      mediaParts: [
        {
          mimeType: 'image/jpeg',
          dataBase64: Buffer.from('fake-jpeg-bytes').toString('base64'),
          fileName: 'email-screenshot.jpg',
        },
      ],
    });

    expect(result.title).toContain('СИТИ 4');
    expect(result.suggestedTaskType).toBe(TaskType.GRAPHICS);

    const [, init] = fetchMock.mock.calls[0]!;
    const sentBody = JSON.parse(String(init?.body)) as {
      contents: Array<{ parts: Array<Record<string, unknown>> }>;
    };
    expect(sentBody.contents[0]?.parts).toHaveLength(2);
    expect(sentBody.contents[0]?.parts[1]).toEqual({
      inlineData: {
        mimeType: 'image/jpeg',
        data: Buffer.from('fake-jpeg-bytes').toString('base64'),
      },
    });
  });

  it('сопоставляет suggestedProjectIndex из ответа Gemini обратно в projectId', async () => {
    const mockFetch = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        title: 'Грейд кофе',
                        summary: 'Усилить контраст на пэкшоте.',
                        suggestedProjectIndex: 2,
                        suggestedTaskType: 'COLOR',
                        suggestedDeadline: null,
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    global.fetch = mockFetch;

    const provider = new GeminiAiProvider(
      {
        apiKey: secretApiKey,
        model: 'gemini-2.5-flash',
        baseUrl: proxyBaseUrl,
      },
      { retryDelayMs: 0 },
    );

    const result = await provider.analyze(sampleInput);
    expect(result.suggestedProjectId).toBe('proj-coffee');
  });
});
