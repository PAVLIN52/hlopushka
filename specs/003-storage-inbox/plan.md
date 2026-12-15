# План реализации: Хранилище (Google Диск) и «Пачка» материалов (`003-storage-inbox`)

## 1. Constitution Check (принципы I–VIII)
- **I. ООП-ядро:** паттерн **Proxy** (`StorageFolderCacheProxy`, `IStorageFolderResolver`) в `backend/src/core/patterns/proxy/` без зависимостей от NestJS/Prisma/Google API, 100% юнит-тесты без БД.
- **II. Дженерики:** `InboxRepository` и `AttachmentsRepository` реализуют `IRepository<T>`; 0 `any`.
- **III. Исключения:** коды `STORAGE_NOT_CONNECTED`, `STORAGE_PROVIDER_ERROR`, `INBOX_ITEM_NOT_FOUND`, `ATTACHMENT_NOT_FOUND`, `FILE_TOO_LARGE`, `INVALID_EXTERNAL_URL` в `ErrorCodes`.
- **IV. Ресурсы:** `StorageFolderCacheProxy.dispose()`, `GoogleDriveStorageProvider.dispose()`, `LocalDevStorageProvider.dispose()`, `onModuleDestroy()` и очистка потоков в `try/finally`.
- **V. Паттерны:** **Proxy** (кэширующий прокси метаданных папок облака с TTL), **Adapter/Strategy** (`IStorageProvider` → `GoogleDriveStorageProvider` / `LocalDevStorageProvider`).
- **VIII. Структура:** `backend/src/core/patterns/proxy/`, `backend/src/infrastructure/storage/`, `backend/src/modules/{storage,inbox,attachments}/`, `shared/src/contracts/{storage,inbox}.ts`, `frontend/src/{features,components}/materials/` + `studios/[studioId]/integrations` + `projects/[id]/materials`.

## 2. UML-фрагмент (Proxy и IStorageProvider)
```mermaid
classDiagram
    class IStorageFolderResolver {
        <<interface>>
        +resolveFolder(key: string) Promise~IStorageFolderMeta~
        +dispose() void
    }
    class StorageFolderCacheProxy {
        -realResolver: IStorageFolderResolver
        -cache: Map~string, CacheEntry~
        -ttlMs: number
        +resolveFolder(key: string) Promise~IStorageFolderMeta~
        +invalidate(key: string) void
        +dispose() void
    }
    class IStorageProvider {
        <<interface>>
        +ensureProjectFolder(input) Promise~IStorageFolderMeta~
        +uploadFile(input) Promise~IUploadedFileResult~
        +deleteFile(fileId, credentials) Promise~void~
        +dispose() void
    }
    class GoogleDriveStorageProvider
    class LocalDevStorageProvider

    IStorageFolderResolver <|.. StorageFolderCacheProxy
    StorageFolderCacheProxy o--> IStorageFolderResolver
    IStorageProvider <|.. GoogleDriveStorageProvider
    IStorageProvider <|.. LocalDevStorageProvider
```
