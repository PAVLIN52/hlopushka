# Диаграмма последовательности: облачное хранилище, загрузка файла и конвертация «Пачки» в задачу (`003-storage-inbox`)

```mermaid
sequenceDiagram
    actor Member as Участник (HEAD / MEMBER)
    participant UI as Next.js (/materials, TaskDialog)
    participant AttCtrl as AttachmentsController
    participant AttSvc as AttachmentsService
    participant StorSvc as StorageService
    participant Proxy as StorageFolderCacheProxy (core)
    participant Drive as GoogleDrive / LocalDev Provider
    participant DB as PostgreSQL (Prisma)
    actor Head as Руководитель (HEAD)
    participant InboxCtrl as InboxController
    participant InboxSvc as InboxService
    participant TasksSvc as TasksService
    participant Bus as BoardEventBus (Socket.IO)

    rect rgb(238, 244, 255)
        Note over Member,DB: 1. Загрузка файла в облако проекта через Proxy-кэш папок
        Member->>UI: Выбирает файл в «Материалах» или TaskDialog
        UI->>AttCtrl: POST /api/projects/:id/attachments/upload (multipart)
        AttCtrl->>AttSvc: uploadFile(projectId, userId, file, dto)
        AttSvc->>StorSvc: resolveProviderForStudio(studioId)
        StorSvc-->>AttSvc: { provider, decryptedCredentials }
        AttSvc->>Drive: uploadFile(...)
        Drive->>Proxy: resolveFolder("studio/project/Материалы")
        alt Кэш-промах
            Proxy->>Drive: Создать/найти папку в Google Drive
            Drive-->>Proxy: IStorageFolderMeta
        end
        Proxy-->>Drive: folderId
        Drive-->>AttSvc: { providerFileId, webViewLink, sizeBytes }
        AttSvc->>DB: INSERT Attachment (метаданные + ссылка, без файла в БД)
        DB-->>AttSvc: AttachmentDto
        AttSvc-->>UI: 201 AttachmentDto
    end

    rect rgb(240, 253, 244)
        Note over Head,Bus: 2. Конвертация материала «Пачки» в задачу на доске в 1 клик
        Head->>UI: Нажимает «В задачу» на карточке материала
        UI->>InboxCtrl: POST /api/projects/:id/inbox/:itemId/convert-to-task
        InboxCtrl->>InboxSvc: convertToTask(projectId, itemId, headId, dto)
        InboxSvc->>TasksSvc: create(projectId, headId, { stage: TODO, ... })
        TasksSvc->>DB: INSERT Task
        TasksSvc->>Bus: emit("task.created")
        InboxSvc->>DB: UPDATE InboxItem (CONVERTED, taskId) + UPDATE Attachment SET taskId
        InboxSvc-->>UI: 201 { item, task }
    end
```
