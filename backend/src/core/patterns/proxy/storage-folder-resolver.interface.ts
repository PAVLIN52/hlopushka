/** Метаданные папки проекта в облачном хранилище. */
export interface IStorageFolderMeta {
  /** Идентификатор папки у провайдера хранилища. */
  readonly folderId: string;
  /** Отображаемое название папки. */
  readonly name: string;
  /** Ссылка на просмотр папки в веб-интерфейсе провайдера (если доступна). */
  readonly webViewLink?: string;
}

/**
 * Контракт резолвера папок облачного хранилища (субъект паттерна Proxy).
 *
 * Реализуется как реальным резолвером провайдера, так и кэширующим прокси
 * `StorageFolderCacheProxy`.
 */
export interface IStorageFolderResolver {
  /** Находит или создаёт папку по ключу и возвращает её метаданные. */
  resolveFolder(key: string): Promise<IStorageFolderMeta>;
  /** Детерминированно освобождает внутренние ресурсы резолвера (принцип IV). */
  dispose(): void;
}
