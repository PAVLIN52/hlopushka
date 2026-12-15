# Диаграмма последовательности: Telegram-бот, ИИ-разбор и сохранение в «Пачку» (`004-telegram-ai-inbox`)

```mermaid
sequenceDiagram
    actor Producer as "Продюсер (HEAD / MEMBER)"
    participant UI as "Next.js (/integrations)"
    participant TgCtrl as "TelegramController / Webhook"
    participant TgSvc as TelegramService
    participant TgClient as "ITelegramClient (Http / Noop)"
    participant AI as "IAiMessageAnalyzer (Gemini / Heuristic)"
    participant Storage as "IStorageProvider (Google Drive / Local)"
    participant InboxSvc as InboxService
    participant DB as "PostgreSQL (Prisma)"
    participant Bus as "BoardEventBus (Socket.IO)"

    rect rgb(238, 244, 255)
        Note over Producer,DB: 1. Привязка личного аккаунта (/start) и группового чата студии (/link)
        Producer->>UI: Нажимает «Привязать мой Telegram»
        UI->>TgCtrl: POST /api/telegram/me/link-code
        TgCtrl->>TgSvc: createUserLinkCode(userId)
        TgSvc->>DB: INSERT TelegramLinkCode (TTL 15 мин)
        TgSvc-->>UI: 201 { code, command: "/start <code>" }

        Producer->>TgClient: Отправляет /start <code> в ЛС боту
        TgClient->>TgCtrl: POST /api/telegram/webhook (X-Telegram-Bot-Api-Secret-Token)
        TgCtrl->>TgSvc: verifyWebhookSecret() + handleUpdate(update)
        TgSvc->>DB: Проверка кода + UPDATE User.telegramId
        TgSvc->>TgClient: sendMessage("Аккаунт привязан")

        Producer->>UI: HEAD запрашивает код для группы
        UI->>TgCtrl: POST /api/studios/:studioId/telegram/link-code
        TgCtrl->>TgSvc: createStudioChatLinkCode(studioId, userId)
        TgSvc->>DB: INSERT TelegramLinkCode (kind=GROUP)
        TgSvc-->>UI: 201 { code, command: "/link <code>" }

        Producer->>TgClient: Отправляет /link <code> в групповом чате
        TgClient->>TgCtrl: Webhook / long polling update
        TgCtrl->>TgSvc: handleUpdate(update)
        TgSvc->>DB: INSERT TelegramChatLink (studioId, chatId)
        TgSvc->>TgClient: sendMessage("Группа привязана к студии")
    end

    rect rgb(248, 250, 252)
        Note over Producer,DB: 2. Тихий кольцевой буфер группы (до 50 сообщений, без вызовов ИИ)
        Producer->>TgClient: Обычные сообщения и файлы в групповом чате
        TgClient->>TgSvc: handleUpdate(message)
        TgSvc->>DB: INSERT TelegramMessageBuffer (обрезка до 50 сообщений, TTL 24 ч)
        Note right of TgSvc: Вызовы IAiMessageAnalyzer не выполняются
    end

    rect rgb(254, 249, 195)
        Note over Producer,DB: 3. Команда /add 5, ИИ-разбор и черновик с inline-клавиатурой
        Producer->>TgClient: Отправляет "/add 5" в группе
        TgClient->>TgSvc: handleUpdate(command: /add 5)
        TgSvc->>DB: SELECT 5 последних сообщений из TelegramMessageBuffer + проекты студии
        DB-->>TgSvc: messages[], files[], projects[]
        TgSvc->>AI: analyze({ messages, projects, projectHint })
        Note right of AI: GeminiAiProvider (GEMINI_BASE_URL) или fallback на FallbackHeuristicAiAnalyzer
        AI-->>TgSvc: { title, summary, suggestedProjectId, suggestedTaskType, suggestedDeadline }
        TgSvc->>DB: INSERT TelegramPendingDraft (TTL 24 ч)
        DB-->>TgSvc: draft
        TgSvc->>TgClient: sendMessage(карточка черновика + inline-кнопки)
        TgClient-->>Producer: Сообщение с кнопками [✅ В «Проект»], [➕ Сразу в задачу], [🔔 Сохранить и уведомить]
    end

    rect rgb(240, 253, 244)
        Note over Producer,Bus: 4. Подтверждение продюсером: перенос файлов, «Пачка», задача и уведомления
        Producer->>TgClient: Нажимает [✅ В «Проект»] или [➕ Сразу в задачу]
        TgClient->>TgSvc: handleUpdate(callback_query: tg:save:<id> / tg:task:<id>)
        TgSvc->>DB: SELECT TelegramPendingDraft + проверка прав участника

        loop Для каждого прикреплённого файла в черновике
            TgSvc->>TgClient: downloadFile(fileId) (Local Bot API до 2 ГБ / облачный Bot API)
            TgClient-->>TgSvc: { buffer, sizeBytes }
            TgSvc->>Storage: uploadFile(folder="Telegram", buffer, fileName)
            Storage-->>TgSvc: { providerFileId, webViewLink, sizeBytes }
        end

        TgSvc->>DB: INSERT InboxItem (source=TELEGRAM) + INSERT Attachment
        DB-->>TgSvc: inboxItem

        opt Нажата кнопка [➕ Сразу в задачу] (только HEAD)
            TgSvc->>InboxSvc: convertToTask(projectId, inboxItem.id, userId, dto)
            InboxSvc->>DB: INSERT Task (stage=TODO) + UPDATE InboxItem (CONVERTED) + перенос Attachment
            InboxSvc->>Bus: notify("task.created")
        end

        opt Нажата кнопка [🔔 Сохранить и уведомить]
            TgSvc->>DB: SELECT участники проекта (linked + notificationsEnabled)
            TgSvc->>TgClient: sendMessage(личное уведомление участникам)
        end

        TgSvc->>DB: DELETE TelegramPendingDraft
        TgSvc->>TgClient: editMessageText("Сохранено") + answerCallbackQuery()
    end
```
