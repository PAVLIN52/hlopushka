# Модель данных 004

- `User`: добавлены `telegramUserId BigInt? @unique`, `telegramUsername VarChar(100)?`, `telegramNotificationsEnabled Boolean @default(true)`.
- `TelegramLinkCode`: одноразовые коды (`USER | STUDIO_CHAT`), `code @unique`, `expiresAt`, `consumedAt`.
- `TelegramChatLink`: привязка Telegram-чата (`chatId @unique`) к `Studio`, `title`, `linkedById`.
- `TelegramMessageBuffer`: кольцевой буфер последних 50 сообщений чата (`chatId`, `messageId`, `senderName`, `text`, `attachmentsJson`, `sentAt`, `expiresAt`).
- `TelegramPendingDraft`: временный черновик карточки (`studioId`, `chatId`, `createdByUserId`, `suggestedProjectId`, `title`, `summary`, `rawText`, `sender`, `suggestedTaskType`, `suggestedDeadline`, `filesJson`, `expiresAt`).
