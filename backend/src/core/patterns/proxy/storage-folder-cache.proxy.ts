import { ErrorCodes, ValidationException } from '@/core/exceptions';

import type {
  IStorageFolderMeta,
  IStorageFolderResolver,
} from './storage-folder-resolver.interface';

/** Время жизни записи в кэше папок по умолчанию (10 минут). */
export const DEFAULT_FOLDER_CACHE_TTL_MS = 10 * 60_000;

/** Максимальное количество записей в кэше папок по умолчанию. */
export const DEFAULT_FOLDER_CACHE_MAX_ENTRIES = 1_000;

const DEFAULT_SWEEP_INTERVAL_MS = 5 * 60_000;

/** Дополнительные настройки кэширующего прокси папок хранилища. */
export interface IStorageFolderCacheOptions {
  /** Максимальное число записей в кэше (LRU-вытеснение при превышении). */
  readonly maxEntries?: number;
  /** Период фоновой очистки истёкших записей в мс (`0` — отключить таймер). */
  readonly sweepIntervalMs?: number;
}

interface IFolderCacheEntry {
  readonly value: IStorageFolderMeta;
  readonly expiresAt: number;
}

/**
 * Паттерн Proxy. Кэширующий прокси для ленивого разрешения метаданных папок облачного хранилища.
 *
 * Снижает количество обращений к внешнему API провайдера за счёт:
 * - кэширования результатов `resolveFolder(key)` в памяти с ограничением по TTL и LRU-лимитом;
 * - дедупликации одновременных запросов одного и того же ключа (`inFlight`),
 *   не кэшируя отклонённые и инвалидированные в полёте вызовы;
 * - детерминированного освобождения ресурсов через `dispose()` (принцип IV).
 */
export class StorageFolderCacheProxy implements IStorageFolderResolver {
  private readonly realResolver: IStorageFolderResolver;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, IFolderCacheEntry>();
  private readonly inFlight = new Map<string, Promise<IStorageFolderMeta>>();
  private sweepTimer: NodeJS.Timeout | null = null;

  /**
   * @param realResolver реальный резолвер папок облачного хранилища
   * @param ttlMs время жизни записи в кэше в миллисекундах (по умолчанию 10 минут)
   * @param now источник текущего времени в миллисекундах (для детерминированных тестов)
   * @param maxEntriesOrOptions лимит записей (по умолчанию 1000) или объект опций кэша
   */
  constructor(
    realResolver: IStorageFolderResolver,
    ttlMs = DEFAULT_FOLDER_CACHE_TTL_MS,
    now: () => number = () => Date.now(),
    maxEntriesOrOptions: number | IStorageFolderCacheOptions = DEFAULT_FOLDER_CACHE_MAX_ENTRIES,
  ) {
    if (!Number.isFinite(ttlMs) || ttlMs < 0) {
      throw new ValidationException(
        'Время жизни кэша (ttlMs) должно быть неотрицательным конечным числом',
        { ttlMs },
        ErrorCodes.VALIDATION,
      );
    }

    const maxEntries =
      typeof maxEntriesOrOptions === 'number'
        ? maxEntriesOrOptions
        : (maxEntriesOrOptions.maxEntries ?? DEFAULT_FOLDER_CACHE_MAX_ENTRIES);
    const sweepIntervalMs =
      typeof maxEntriesOrOptions === 'number'
        ? DEFAULT_SWEEP_INTERVAL_MS
        : (maxEntriesOrOptions.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS);

    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new ValidationException(
        'Максимальный размер кэша (maxEntries) должен быть положительным целым числом',
        { maxEntries },
        ErrorCodes.VALIDATION,
      );
    }

    if (!Number.isFinite(sweepIntervalMs) || sweepIntervalMs < 0) {
      throw new ValidationException(
        'Интервал очистки кэша (sweepIntervalMs) должен быть неотрицательным конечным числом',
        { sweepIntervalMs },
        ErrorCodes.VALIDATION,
      );
    }

    this.realResolver = realResolver;
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.now = now;

    if (sweepIntervalMs > 0) {
      this.sweepTimer = setInterval(() => {
        this.pruneExpired();
      }, sweepIntervalMs);
      this.sweepTimer.unref();
    }
  }

  /** Текущее количество записей в кэше. */
  public get size(): number {
    return this.cache.size;
  }

  /**
   * Возвращает метаданные папки по ключу из кэша либо запрашивает их у реального резолвера.
   * Одновременные вызовы для одного ключа разделяют один и тот же запрос.
   * При попадании в кэш обновляет LRU-позицию ключа.
   */
  public async resolveFolder(key: string): Promise<IStorageFolderMeta> {
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      if (cached.expiresAt > this.now()) {
        this.cache.delete(key);
        this.cache.set(key, cached);
        return cached.value;
      }
      this.cache.delete(key);
    }

    const existing = this.inFlight.get(key);
    if (existing !== undefined) {
      return existing;
    }

    const pending = this.fetchAndCache(key, () => this.inFlight.get(key) === pending);
    this.inFlight.set(key, pending);

    try {
      return await pending;
    } finally {
      if (this.inFlight.get(key) === pending) {
        this.inFlight.delete(key);
      }
    }
  }

  /** Удаляет из кэша и списка активных запросов конкретный ключ. */
  public invalidate(key: string): void {
    this.cache.delete(key);
    this.inFlight.delete(key);
  }

  /** Удаляет из кэша и списка активных запросов все ключи, начинающиеся с указанного префикса. */
  public invalidatePrefix(prefix: string): void {
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
      }
    }
    for (const key of this.inFlight.keys()) {
      if (key.startsWith(prefix)) {
        this.inFlight.delete(key);
      }
    }
  }

  /** Полностью очищает кэш метаданных папок и список активных запросов. */
  public clear(): void {
    this.cache.clear();
    this.inFlight.clear();
  }

  /** Удаляет все просроченные записи из кэша. */
  public pruneExpired(currentTime = this.now()): void {
    for (const [key, entry] of this.cache) {
      if (entry.expiresAt <= currentTime) {
        this.cache.delete(key);
      }
    }
  }

  private async fetchAndCache(
    key: string,
    isStillCurrent: () => boolean,
  ): Promise<IStorageFolderMeta> {
    const value = await this.realResolver.resolveFolder(key);
    if (isStillCurrent()) {
      const currentTime = this.now();
      this.pruneExpired(currentTime);

      if (this.cache.has(key)) {
        this.cache.delete(key);
      } else {
        while (this.cache.size >= this.maxEntries) {
          const oldestKey = this.cache.keys().next().value;
          if (oldestKey === undefined) {
            break;
          }
          this.cache.delete(oldestKey);
        }
      }

      this.cache.set(key, {
        value,
        expiresAt: currentTime + this.ttlMs,
      });
    }
    return value;
  }

  /** Останавливает таймер очистки, очищает кэш и список активных запросов, затем освобождает реальный резолвер. */
  public dispose(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    this.cache.clear();
    this.inFlight.clear();
    this.realResolver.dispose();
  }
}
