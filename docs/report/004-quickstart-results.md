# Результаты проверки сценариев `specs/004-telegram-ai-inbox/quickstart.md`

**Дата прогона:** 2026-12-15  
**Окружение:** PostgreSQL 16 (Docker), NestJS `backend` (Jest: core / unit / e2e), опциональный Docker-профиль `telegram` (Local Bot API Server).

## Сводка по сценариям

| № | Сценарий | Статус | Подтверждение |
|---|---|---|---|
| 1 | Статусы интеграций студии и пользователя (`GET /api/telegram/me`, `GET /api/studios/:studioId/telegram`, отображение активного ИИ-провайдера) | **PASS** | `backend/test/telegram-ai.e2e-spec.ts`, `backend/src/modules/telegram/telegram.service.spec.ts` |
| 2 | Личная привязка аккаунта (`/start <code>`), управление уведомлениями (`PATCH /api/telegram/me/notifications`) и отвязка (`DELETE /api/telegram/me`) | **PASS** | `backend/test/telegram-ai.e2e-spec.ts`, `backend/src/modules/telegram/telegram.service.spec.ts` |
| 3 | Привязка группового чата студии (`/link <code>`, только `HEAD`), запрет для `MEMBER` и посторонних (`403`), отвязка чата | **PASS** | `backend/test/telegram-ai.e2e-spec.ts`, `backend/src/modules/telegram/telegram.service.spec.ts` |
| 4 | Тихий кольцевой буфер группы (до 50 сообщений на чат, без вызовов ИИ) и команда `/add` → ИИ-разбор (`GeminiAiProvider` / `FallbackHeuristicAiAnalyzer`) → `TelegramPendingDraft` с inline-клавиатурой | **PASS** | `backend/test/telegram-ai.e2e-spec.ts`, `backend/src/core/patterns/strategy/ai-analysis.strategy.spec.ts`, `backend/src/infrastructure/ai/gemini-ai.provider.spec.ts` |
| 5 | Подтверждение черновика (`tg:save` / `tg:task` / `tg:notify`): скачивание файлов, загрузка в папку `Telegram` через `IStorageProvider`, создание `InboxItem` (`source = TELEGRAM`), конвертация в задачу на доске и уведомления участников | **PASS** | `backend/test/telegram-ai.e2e-spec.ts`, `backend/src/modules/telegram/telegram.service.spec.ts` |
| 6 | Защита webhook `POST /api/telegram/webhook`: проверка `X-Telegram-Bot-Api-Secret-Token` в constant-time (`timingSafeEqual`) с отклонением `403 TELEGRAM_WEBHOOK_FORBIDDEN` и rate-limit (`120 req/min`) | **PASS** | `backend/test/telegram-ai.e2e-spec.ts`, `backend/src/modules/telegram/telegram.service.spec.ts` |

## Инфраструктура и безопасность
- **Защита webhook в constant-time:** `TelegramService.verifyWebhookSecret()` сравнивает SHA-256 хеш заголовка `X-Telegram-Bot-Api-Secret-Token` через `crypto.timingSafeEqual`; неверный или отсутствующий заголовок отклоняется с `403 TELEGRAM_WEBHOOK_FORBIDDEN`.
- **Docker-профиль Local Bot API Server (`telegram`):** в `docker-compose.yml` добавлен сервис `telegram-bot-api` (`aiogram/telegram-bot-api:latest`, `profiles: ["telegram"]`, внутренний порт `8081`, общий том `telegram-bot-api-data`). `HttpTelegramClient` поддерживает `TELEGRAM_API_BASE_URL` и прямое чтение локального `file_path` для передачи файлов до 2 ГБ, проверено в `backend/src/infrastructure/telegram/telegram-infra.spec.ts`.
- **Поддержка прокси Gemini API (`GEMINI_BASE_URL`):** `GeminiAiProvider` формирует URL поверх настраиваемого `GEMINI_BASE_URL`, передаёт API-ключ исключительно через заголовок `x-goog-api-key`, повторяет запрос при `429`/`5xx` и при сбое деградирует до локального `FallbackHeuristicAiAnalyzer`, проверено в `backend/src/infrastructure/ai/gemini-ai.provider.spec.ts`.

## Результаты автоматических проверок
- `npm run test:core -w backend`: **113/113 PASS** (без БД, включая `ai-analysis.strategy.spec.ts`)
- `npm run test:unit -w backend`: **253/253 PASS** (включая `gemini-ai.provider.spec.ts`, `telegram-infra.spec.ts`, `telegram.service.spec.ts`)
- `npm run test:e2e -w backend`: **136/136 PASS** (включая `telegram-ai.e2e-spec.ts`)
