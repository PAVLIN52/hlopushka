# Результаты проверки сценариев `specs/003-storage-inbox/quickstart.md`

**Дата прогона:** 2026-12-15  
**Окружение:** PostgreSQL 16 (Docker), production-сборка `backend` (`:4000`) и `frontend` (`:3000`), Chromium (Playwright) + Jest (core/unit/e2e) + Vitest.

## Сводка по сценариям

| № | Сценарий | Статус | Подтверждение |
|---|---|---|---|
| 1 | Интеграции студии (`/studios/:studioId/integrations`, Google Диск / Локальный режим) | **PASS** | `frontend/e2e/storage-inbox.spec.ts`, `backend/test/storage-inbox.e2e-spec.ts`, `docs/screenshots/003/01-studio-integrations.png` |
| 2 | «Пачка» материалов (`/projects/:id/materials`): загрузка файла, внешняя ссылка, добавление от `HEAD` и `MEMBER` | **PASS** | `frontend/e2e/storage-inbox.spec.ts`, `backend/test/storage-inbox.e2e-spec.ts`, `docs/screenshots/003/02-project-materials-inbox.png` |
| 3 | Конвертация материала в задачу в 1 клик (`HEAD` — Аня) с переносом вложений и скрытием действий у `MEMBER` | **PASS** | `frontend/e2e/storage-inbox.spec.ts`, `backend/test/storage-inbox.e2e-spec.ts` |
| 4 | Блок «Вложения» в `TaskDialog` (просмотр, добавление ссылки от `MEMBER`, запрет удаления для `MEMBER`) | **PASS** | `frontend/e2e/storage-inbox.spec.ts`, `docs/screenshots/003/03-task-dialog-attachments.png` |

## Результаты автоматических проверок
- `npm run test:core -w backend`: **95/95 PASS** (14 наборов, без БД)
- `npm run test:unit -w backend`: **187/187 PASS** (17 наборов)
- `npm run test:e2e -w backend`: **130/130 PASS** (11 наборов, включая `storage-inbox.e2e-spec.ts`)
- `npm run test -w frontend` (Vitest): **49/49 PASS** (5 наборов)
- `npm run test:e2e -w frontend` (Playwright): **10/10 PASS** (`34.0s`, `SC-003 = 149.8 ms < 2000 ms`, `SC-002 p95 = 19.9 ms < 1000 ms`)
- `npm run lint`, `npm run lint -w frontend`, `npm run build`: **PASS (0 ошибок, 0 предупреждений)**
