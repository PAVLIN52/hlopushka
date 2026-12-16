import { CustomException, ErrorCodes, ValidationException } from '@/core/exceptions';

import {
  DEFAULT_FOLDER_CACHE_MAX_ENTRIES,
  DEFAULT_FOLDER_CACHE_TTL_MS,
  IStorageFolderMeta,
  IStorageFolderResolver,
  StorageFolderCacheProxy,
} from './index';

describe('StorageFolderCacheProxy (паттерн Proxy)', () => {
  const createMeta = (
    folderId: string,
    name = `Папка ${folderId}`,
    webViewLink?: string,
  ): IStorageFolderMeta => ({
    folderId,
    name,
    ...(webViewLink !== undefined ? { webViewLink } : {}),
  });

  const createMockResolver = () => {
    const resolveFolder = jest.fn<Promise<IStorageFolderMeta>, [string]>();
    const dispose = jest.fn<void, []>();
    const resolver: IStorageFolderResolver = {
      resolveFolder,
      dispose,
    };
    return { resolver, resolveFolder, dispose };
  };

  it('кэширует результат при промахе (miss) и возвращает из кэша при повторном обращении (hit)', async () => {
    let currentTime = 1_000;
    const { resolver, resolveFolder } = createMockResolver();
    const expected = createMeta('drv-1', 'Реклама кофе', 'https://drive.google.com/drive/folders/drv-1');
    resolveFolder.mockResolvedValue(expected);

    const proxy = new StorageFolderCacheProxy(resolver, 5_000, () => currentTime);

    expect(proxy.size).toBe(0);

    const first = await proxy.resolveFolder('studio-1:project-1');
    expect(first).toEqual(expected);
    expect(resolveFolder).toHaveBeenCalledTimes(1);
    expect(resolveFolder).toHaveBeenCalledWith('studio-1:project-1');
    expect(proxy.size).toBe(1);

    currentTime += 4_999;
    const second = await proxy.resolveFolder('studio-1:project-1');
    expect(second).toBe(first);
    expect(resolveFolder).toHaveBeenCalledTimes(1);
  });

  it('повторно обращается к реальному резолверу после истечения TTL', async () => {
    let currentTime = 10_000;
    const { resolver, resolveFolder } = createMockResolver();
    const v1 = createMeta('drv-v1', 'Папка v1');
    const v2 = createMeta('drv-v2', 'Папка v2');
    resolveFolder.mockResolvedValueOnce(v1).mockResolvedValueOnce(v2);

    const proxy = new StorageFolderCacheProxy(resolver, 60_000, () => currentTime);

    expect(await proxy.resolveFolder('studio-1:project-1')).toEqual(v1);
    expect(resolveFolder).toHaveBeenCalledTimes(1);

    currentTime += 60_000;
    expect(await proxy.resolveFolder('studio-1:project-1')).toEqual(v2);
    expect(resolveFolder).toHaveBeenCalledTimes(2);
    expect(proxy.size).toBe(1);
  });

  it('использует TTL по умолчанию (10 минут)', async () => {
    let currentTime = 0;
    const { resolver, resolveFolder } = createMockResolver();
    resolveFolder
      .mockResolvedValueOnce(createMeta('drv-1'))
      .mockResolvedValueOnce(createMeta('drv-2'));

    const proxy = new StorageFolderCacheProxy(resolver, undefined, () => currentTime);

    expect(DEFAULT_FOLDER_CACHE_TTL_MS).toBe(10 * 60_000);
    await proxy.resolveFolder('k1');
    currentTime = DEFAULT_FOLDER_CACHE_TTL_MS - 1;
    await proxy.resolveFolder('k1');
    expect(resolveFolder).toHaveBeenCalledTimes(1);

    currentTime = DEFAULT_FOLDER_CACHE_TTL_MS;
    await proxy.resolveFolder('k1');
    expect(resolveFolder).toHaveBeenCalledTimes(2);
  });

  it('дедуплицирует одновременные запросы одного ключа через inFlight', async () => {
    const { resolver, resolveFolder } = createMockResolver();
    let resolvePending!: (meta: IStorageFolderMeta) => void;
    resolveFolder.mockImplementation(
      () =>
        new Promise<IStorageFolderMeta>((resolve) => {
          resolvePending = resolve;
        }),
    );

    const proxy = new StorageFolderCacheProxy(resolver, 10_000, () => 1_000);

    const p1 = proxy.resolveFolder('studio-1:project-42');
    const p2 = proxy.resolveFolder('studio-1:project-42');
    const p3 = proxy.resolveFolder('studio-1:project-42');

    expect(resolveFolder).toHaveBeenCalledTimes(1);

    const expected = createMeta('drv-42', 'Проект 42');
    resolvePending(expected);

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1).toEqual(expected);
    expect(r2).toEqual(expected);
    expect(r3).toEqual(expected);
    expect(resolveFolder).toHaveBeenCalledTimes(1);
    expect(proxy.size).toBe(1);
  });

  it('не кэширует ошибку и очищает inFlight, позволяя повторить запрос', async () => {
    const { resolver, resolveFolder } = createMockResolver();
    let rejectPending!: (err: Error) => void;
    const providerError = new CustomException(
      'Google Drive недоступен',
      { status: 503 },
      ErrorCodes.STORAGE_PROVIDER_ERROR,
    );
    const recoveredMeta = createMeta('drv-recovered', 'Восстановленная папка');

    resolveFolder
      .mockImplementationOnce(
        () =>
          new Promise<IStorageFolderMeta>((_resolve, reject) => {
            rejectPending = reject;
          }),
      )
      .mockResolvedValueOnce(recoveredMeta);

    const proxy = new StorageFolderCacheProxy(resolver, 10_000, () => 1_000);

    const p1 = proxy.resolveFolder('studio-1:project-err');
    const p2 = proxy.resolveFolder('studio-1:project-err');
    expect(resolveFolder).toHaveBeenCalledTimes(1);

    rejectPending(providerError);

    await expect(p1).rejects.toBe(providerError);
    await expect(p2).rejects.toBe(providerError);
    expect(proxy.size).toBe(0);

    const retry = await proxy.resolveFolder('studio-1:project-err');
    expect(retry).toEqual(recoveredMeta);
    expect(resolveFolder).toHaveBeenCalledTimes(2);
    expect(proxy.size).toBe(1);
  });

  it('invalidate() удаляет только указанный ключ из кэша', async () => {
    const { resolver, resolveFolder } = createMockResolver();
    resolveFolder.mockImplementation(async (key) => createMeta(`id:${key}`, key));

    const proxy = new StorageFolderCacheProxy(resolver, 10_000, () => 1_000);

    await proxy.resolveFolder('studio-1:p1');
    await proxy.resolveFolder('studio-1:p2');
    expect(proxy.size).toBe(2);

    proxy.invalidate('studio-1:p1');
    expect(proxy.size).toBe(1);

    await proxy.resolveFolder('studio-1:p2');
    expect(resolveFolder).toHaveBeenCalledTimes(2);

    await proxy.resolveFolder('studio-1:p1');
    expect(resolveFolder).toHaveBeenCalledTimes(3);
  });

  it('invalidatePrefix() удаляет все ключи с заданным префиксом и не трогает остальные', async () => {
    const { resolver, resolveFolder } = createMockResolver();
    resolveFolder.mockImplementation(async (key) => createMeta(`id:${key}`, key));

    const proxy = new StorageFolderCacheProxy(resolver, 10_000, () => 1_000);

    await proxy.resolveFolder('studio-1:p1');
    await proxy.resolveFolder('studio-1:p2');
    await proxy.resolveFolder('studio-2:p1');
    expect(proxy.size).toBe(3);

    proxy.invalidatePrefix('studio-1:');
    expect(proxy.size).toBe(1);

    await proxy.resolveFolder('studio-2:p1');
    expect(resolveFolder).toHaveBeenCalledTimes(3);

    await proxy.resolveFolder('studio-1:p1');
    expect(resolveFolder).toHaveBeenCalledTimes(4);
  });

  it('clear() очищает весь кэш без вызова realResolver.dispose()', async () => {
    const { resolver, resolveFolder, dispose } = createMockResolver();
    resolveFolder.mockImplementation(async (key) => createMeta(`id:${key}`, key));

    const proxy = new StorageFolderCacheProxy(resolver, 10_000, () => 1_000);

    await proxy.resolveFolder('k1');
    await proxy.resolveFolder('k2');
    expect(proxy.size).toBe(2);

    proxy.clear();
    expect(proxy.size).toBe(0);
    expect(dispose).not.toHaveBeenCalled();
  });

  it('dispose() очищает кэш и inFlight, не сохраняет запоздавшие ответы и вызывает realResolver.dispose()', async () => {
    const { resolver, resolveFolder, dispose } = createMockResolver();
    let resolveInFlight!: (meta: IStorageFolderMeta) => void;

    resolveFolder
      .mockResolvedValueOnce(createMeta('drv-cached'))
      .mockImplementationOnce(
        () =>
          new Promise<IStorageFolderMeta>((resolve) => {
            resolveInFlight = resolve;
          }),
      );

    const proxy = new StorageFolderCacheProxy(resolver, 10_000, () => 1_000);

    await proxy.resolveFolder('k-cached');
    expect(proxy.size).toBe(1);

    const pending = proxy.resolveFolder('k-inflight');
    proxy.dispose();

    expect(proxy.size).toBe(0);
    expect(dispose).toHaveBeenCalledTimes(1);

    resolveInFlight(createMeta('drv-late'));
    await pending;
    expect(proxy.size).toBe(0);
  });

  it('выбрасывает ValidationException при некорректном ttlMs или maxEntries', () => {
    const { resolver } = createMockResolver();

    expect(() => new StorageFolderCacheProxy(resolver, -1)).toThrow(ValidationException);
    expect(() => new StorageFolderCacheProxy(resolver, Number.NaN)).toThrow(ValidationException);
    expect(() => new StorageFolderCacheProxy(resolver, Number.POSITIVE_INFINITY)).toThrow(
      ValidationException,
    );
    expect(() => new StorageFolderCacheProxy(resolver, 1_000, Date.now, 0)).toThrow(
      ValidationException,
    );
    expect(() => new StorageFolderCacheProxy(resolver, 1_000, Date.now, -5)).toThrow(
      ValidationException,
    );
    expect(() => new StorageFolderCacheProxy(resolver, 1_000, Date.now, 1.5)).toThrow(
      ValidationException,
    );
    expect(DEFAULT_FOLDER_CACHE_MAX_ENTRIES).toBe(1_000);
  });

  it('ограничивает размер кэша через maxEntries с LRU-вытеснением и обновлением позиции на hit', async () => {
    const { resolver, resolveFolder } = createMockResolver();
    resolveFolder.mockImplementation(async (key) => createMeta(`id:${key}`, key));

    const proxy = new StorageFolderCacheProxy(resolver, 60_000, () => 1_000, {
      maxEntries: 2,
      sweepIntervalMs: 0,
    });

    await proxy.resolveFolder('k1');
    await proxy.resolveFolder('k2');
    expect(proxy.size).toBe(2);

    // Обращение к k1 делает его наиболее свежим, поэтому вытеснится k2.
    await proxy.resolveFolder('k1');
    expect(resolveFolder).toHaveBeenCalledTimes(2);

    await proxy.resolveFolder('k3');
    expect(proxy.size).toBe(2);
    expect(resolveFolder).toHaveBeenCalledTimes(3);

    // k1 и k3 в кэше — новых вызовов резолвера нет.
    await proxy.resolveFolder('k1');
    await proxy.resolveFolder('k3');
    expect(resolveFolder).toHaveBeenCalledTimes(3);

    // k2 был вытеснен — идёт повторный запрос к реальному резолверу.
    await proxy.resolveFolder('k2');
    expect(resolveFolder).toHaveBeenCalledTimes(4);
    expect(proxy.size).toBe(2);

    proxy.dispose();
  });

  it('удаляет просроченные записи при вставке новой записи вместо вытеснения актуальной', async () => {
    let currentTime = 1_000;
    const { resolver, resolveFolder } = createMockResolver();
    resolveFolder.mockImplementation(async (key) => createMeta(`id:${key}`, key));

    const proxy = new StorageFolderCacheProxy(resolver, 5_000, () => currentTime, {
      maxEntries: 2,
      sweepIntervalMs: 0,
    });

    await proxy.resolveFolder('k1');
    currentTime = 4_000;
    await proxy.resolveFolder('k2');

    // k1 истекает в 6_000, k2 действителен до 9_000.
    currentTime = 6_500;
    await proxy.resolveFolder('k3');
    expect(proxy.size).toBe(2);

    // k2 остался в кэше (не был вытеснен), потому что просроченный k1 был очищен первым.
    await proxy.resolveFolder('k2');
    expect(resolveFolder).toHaveBeenCalledTimes(3);

    proxy.dispose();
  });

  it('invalidate(), invalidatePrefix() и clear() отменяют кэширование запоздалых in-flight ответов (#45)', async () => {
    const { resolver, resolveFolder } = createMockResolver();
    const resolvers = new Map<string, (meta: IStorageFolderMeta) => void>();
    resolveFolder.mockImplementation(
      (key) =>
        new Promise<IStorageFolderMeta>((resolve) => {
          resolvers.set(`${key}#${resolveFolder.mock.calls.length}`, resolve);
        }),
    );

    const proxy = new StorageFolderCacheProxy(resolver, 60_000, () => 1_000, {
      sweepIntervalMs: 0,
    });

    // 1. invalidate(key) во время in-flight
    const p1 = proxy.resolveFolder('studio-1:p1');
    proxy.invalidate('studio-1:p1');
    resolvers.get('studio-1:p1#1')!(createMeta('stale-1'));
    await expect(p1).resolves.toEqual(createMeta('stale-1'));
    expect(proxy.size).toBe(0);

    // 2. invalidatePrefix(prefix) во время in-flight
    const p2 = proxy.resolveFolder('studio-1:p2');
    const pOther = proxy.resolveFolder('studio-2:p1');
    proxy.invalidatePrefix('studio-1:');
    resolvers.get('studio-1:p2#2')!(createMeta('stale-2'));
    resolvers.get('studio-2:p1#3')!(createMeta('fresh-other'));
    await Promise.all([p2, pOther]);
    expect(proxy.size).toBe(1);

    // 3. clear() во время in-flight
    const p3 = proxy.resolveFolder('studio-3:p1');
    proxy.clear();
    resolvers.get('studio-3:p1#4')!(createMeta('stale-3'));
    await p3;
    expect(proxy.size).toBe(0);

    proxy.dispose();
  });

  it('содержит все коды ошибок инкремента 003 в ErrorCodes', () => {
    expect(ErrorCodes.STORAGE_NOT_CONNECTED).toBe('STORAGE_NOT_CONNECTED');
    expect(ErrorCodes.STORAGE_PROVIDER_ERROR).toBe('STORAGE_PROVIDER_ERROR');
    expect(ErrorCodes.INBOX_ITEM_NOT_FOUND).toBe('INBOX_ITEM_NOT_FOUND');
    expect(ErrorCodes.ATTACHMENT_NOT_FOUND).toBe('ATTACHMENT_NOT_FOUND');
    expect(ErrorCodes.FILE_TOO_LARGE).toBe('FILE_TOO_LARGE');
    expect(ErrorCodes.INVALID_EXTERNAL_URL).toBe('INVALID_EXTERNAL_URL');
  });
});
