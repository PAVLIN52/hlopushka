# Задачи: Облачное хранилище и «Пачка» материалов (`003-storage-inbox`)

## Фаза 1 — Спецификация, БД и контракты (`base`, `#65`)
- [x] `T301` Создать `specs/003-storage-inbox/` и завести Issues `#65`–`#69`.
- [x] `T302` Добавить `StudioStorageConnection`, `InboxItem`, `Attachment` и перечисления в Prisma + миграцию `20261215120000_storage_inbox` + демо-материалы в `seed.ts`.
- [x] `T303` Добавить контракты `shared/src/contracts/{storage,inbox}.ts`, перечисления в `shared/src/enums.ts` и переменные в `.env.example`.

## Фаза 2 — ООП-ядро Proxy и инфраструктура хранилища (`backend`, `#66`)
- [x] `T304` Реализовать `StorageFolderCacheProxy` (`core/patterns/proxy/`) и коды ошибок в `ErrorCodes` + юнит-тесты ядра.
- [x] `T305` Реализовать `TokenCipher` (`AES-256-GCM`), `IStorageProvider`, `GoogleDriveStorageProvider`, `LocalDevStorageProvider`, расширить `AppConfig` + юнит-тесты.

## Фаза 3 — Бэкенд-модули `storage`, `inbox`, `attachments` (`backend`, `#67`)
- [x] `T306` Реализовать `StorageModule` (статус, Google OAuth2 auth-url с HMAC `state`, callback, отключение).
- [x] `T307` Реализовать `InboxModule` (CRUD материалов проекта, конвертация в задачу в 1 клик с переносом вложений и событием `BoardEventBus`).
- [x] `T308` Реализовать `AttachmentsModule` (загрузка файла в облако, прикрепление внешней ссылки, удаление) + `storage-inbox.e2e-spec.ts`.

## Фаза 4 — Фронтенд (`frontend`, `#68`)
- [x] `T309` API-клиенты, TanStack Query хуки и утилиты в `frontend/src/features/materials/` + Vitest-тесты.
- [x] `T310` Вкладка «Материалы» (`/projects/[id]/materials`), блок «Вложения» в `TaskDialog` и вкладка «Интеграции» студии (`/studios/[studioId]/integrations`).

## Фаза 5 — Playwright, UML и релиз (`documentation`, `#69`)
- [x] `T311` Playwright E2E `frontend/e2e/storage-inbox.spec.ts` + скриншоты в `docs/screenshots/003/`.
- [x] `T312` Обновить `docs/uml/core-classes.md` (Proxy) и добавить `docs/sequence/storage-inbox.md`, прогнать полный набор тестов и открыть PR `develop → main`.
