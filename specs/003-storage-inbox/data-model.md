# Модель данных: Хранилище и «Пачка» материалов (`003-storage-inbox`)

## Новые перечисления
- `StorageProvider`: `GOOGLE_DRIVE`, `LOCAL_DEV`, `EXTERNAL_LINK`
- `InboxSource`: `MANUAL`, `TELEGRAM`, `EMAIL`
- `InboxStatus`: `NEW`, `FILED`, `CONVERTED`, `ARCHIVED`

## Новые модели Prisma
- `StudioStorageConnection` (`1:1` со `Studio`): зашифрованный `encryptedRefreshToken`, `provider`, `accountEmail`, `rootFolderId`, `rootFolderName`, `connectedById`.
- `InboxItem` (`N:1` со `Studio` и `Project`, опционально `1:1` / `N:1` с `Task` после конвертации): `source`, `title`, `summary`, `rawText`, `sender`, `externalId`, `status`, `taskId`, `createdById`.
- `Attachment` (`N:1` с `Project`, опционально `Task` и/или `InboxItem`): `provider`, `providerFileId`, `name`, `mimeType`, `sizeBytes` (`BigInt`), `webViewLink`, `uploadedById`.

## Инварианты
1. При конвертации `InboxItem` → `Task` в одной транзакции создаётся задача (`Stage.TODO`), все вложения с `inboxItemId = item.id` получают `taskId = task.id`, а `InboxItem` обновляется до `status = CONVERTED, taskId = task.id`.
2. `Attachment.projectId` всегда совпадает с `task.projectId` и `inboxItem.projectId`.
3. `StudioStorageConnection.encryptedRefreshToken` никогда не попадает в DTO и логи.
