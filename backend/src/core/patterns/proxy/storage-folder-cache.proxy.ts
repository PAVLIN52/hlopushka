import { ErrorCodes, ValidationException } from '@/core/exceptions';

import type {
  IStorageFolderMeta,
  IStorageFolderResolver,
} from './storage-folder-resolver.interface';

/** Время жизни записи в кэше папок по умолчанию (10 минут). */
export const DEFAULT_FOLDER_CACHE_TTL_MS = 10 * 60_000;

interface IFolderCacheEntry {
  readonly value: IStorageFolderMeta;
  readonly expiresAt: number;
}

/**
 * Паттерн Proxy. Кэширующий прокси для ленивого разрешения метаданных папок облачного хранилища.
 *
 * Снижает количество обращений к внешнему API провайдера за счёт:
 * - кэширования результатов `resolveFolder(key)` в памяти с ограничением по TTL;
 * - дедупликации одновременных запросов одного и того же ключа (`inFlight`),
 *   не кэшируя отклонённые вызовы;
 * - детерминированного освобождения ресурсов через `dispose()` (принцип IV).
 */
export class StorageFolderCacheProxy implements IStorageFolderResolver {
  private readonly realResolver: IStorageFolderResolver;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, IFolderCacheEntry>();
  private readonly inFlight = new Map<string, Promise<IStorageFolderMeta>>();

  /**
   * @param realResolver реальный резолвер папок облачного хранилища
   * @param ttlMs время жизни записи в кэше в миллисекундах (по умолчанию 10 минут)
   * @param now источник текущего времени в миллисекундах (для детерминированных тестов)
   */
  constructor(
    realResolver: IStorageFolderResolver,
    ttlMs = DEFAULT_FOLDER_CACHE_TTL_MS,
    now: () => number = () => Date.now(),
  ) {
    if (!Number.isFinite(ttlMs) || ttlMs < 0) {
      throw new ValidationException(
        'Время жизни кэша (ttlMs) должно быть неотрицательным конечным числом',
        { ttlMs },
        ErrorCodes.VALIDATION,
      );
    }

    this.realResolver = realResolver;
    this.ttlMs = ttlMs;
    this.now = now;
  }

  /** Текущее количество записей в кэше. */
  public get size(): number {
    return this.cache.size;
  }

  /**
   * Возвращает метаданные папки по ключу из кэша либо запрашивает их у реального резолвера.
   * Одновременные вызовы для одного ключа разделяют один и тот же запрос.
   */
  public async resolveFolder(key: string): Promise<IStorageFolderMeta> {
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      if (cached.expiresAt > this.now()) {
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

  /** Удаляет из кэша конкретный ключ. */
  public invalidate(key: string): void {
    this.cache.delete(key);
  }

  /** Удаляет из кэша все ключи, начинающиеся с указанного префикса. */
  public invalidatePrefix(prefix: string): void {
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
      }
    }
  }

  /** Полностью очищает кэш метаданных папок. */
  public clear(): void {
    this.cache.clear();
  }

  private async fetchAndCache(
    key: string,
    isStillCurrent: () => boolean,
  ): Promise<IStorageFolderMeta> {
    const value = await this.realResolver.resolveFolder(key);
    if (isStillCurrent()) {
      this.cache.set(key, {
        value,
        expiresAt: this.now() + this.ttlMs,
      });
    }
    return value;
  }

  /** Очищает кэш и список активных запросов, затем освобождает реальный резолвер. */
  public dispose(): void {
    this.cache.clear();
    this.inFlight.clear();
    this.realResolver.dispose();
  }
}
