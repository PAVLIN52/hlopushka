# План реализации 004

1. **БД и контракты (`base`):**
   - Поля Telegram на `User`, таблицы `TelegramLinkCode`, `TelegramChatLink`, `TelegramMessageBuffer`, `TelegramPendingDraft`.
   - Общие DTO в `shared/src/contracts/telegram.ts`.
   - Конфигурация `telegram` и `gemini` в `AppConfig`, `.env.example`, профиль `telegram` в `docker-compose.yml`.
2. **Ядро и инфраструктура (`backend`):**
   - `IAiMessageAnalyzer` + `FallbackHeuristicAiAnalyzer` в `backend/src/core/patterns/strategy/` (без зависимостей от фреймворка).
   - `GeminiAiProvider` в `backend/src/infrastructure/ai/`.
   - `ITelegramClient`, `HttpTelegramClient` (webhook + long polling + скачивание файлов) и `NoopTelegramClient` в `backend/src/infrastructure/telegram/`.
   - `TelegramModule`: контроллеры (JWT + public webhook), репозиторий, оркестратор команд и inline-кнопок, уведомления участникам.
3. **Фронтенд (`frontend`):**
   - Хуки `frontend/src/features/telegram/`.
   - Карточки личной привязки Telegram, групповых чатов студии и статуса Gemini на `/studios/[studioId]/integrations`.
4. **Проверка и документация:**
   - Core/unit/HTTP E2E, Vitest, Playwright E2E, UML и sequence-диаграммы.
