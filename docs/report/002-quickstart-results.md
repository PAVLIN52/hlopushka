# Результаты проверки сценариев `specs/002-calendar-shifts/quickstart.md`

**Дата прогона:** 2026-12-07  
**Окружение:** PostgreSQL 16 (Docker), production-сборка `backend` (`:4000`) и `frontend` (`:3000`), Chromium (Playwright) + Jest (core/unit/e2e) + Vitest.

## Сводка по сценариям

| № | Сценарий | Статус | Подтверждение |
|---|---|---|---|
| 1 | Календарь проекта и создание смены (`HEAD` — Аня, виды Месяц/Неделя/Список) | **PASS** | `frontend/e2e/calendar.spec.ts`, `docs/screenshots/002/01-project-calendar.png` |
| 2 | Режим просмотра, RSVP («Пойду») и скачивание `.ics` (`MEMBER` — Боря) | **PASS** | `frontend/e2e/calendar.spec.ts`, `backend/test/calendar.e2e-spec.ts`, `docs/screenshots/002/02-member-rsvp-dialog.png` |
| 3 | Сводный календарь студии и изоляция неподключённой Вики | **PASS** | `frontend/e2e/calendar.spec.ts`, `backend/test/calendar.e2e-spec.ts`, `docs/screenshots/002/03-studio-calendar-week.png` |
| 4 | Подписка `webcal://`, строгая фильтрация персонального `.ics`-фида (только привязанные смены и назначенные дедлайны) и ротация токена | **PASS** | `frontend/e2e/calendar.spec.ts`, `backend/test/calendar.e2e-spec.ts`, `docs/screenshots/002/04-subscribe-modal.png` |
| 5 | Отзыв доступа при удалении сотрудника из проекта (очистка `ProjectEventParticipant` и исключение из `.ics`-фида) | **PASS** | `backend/test/calendar.e2e-spec.ts` |

## Результаты автоматических проверок

- `npm run test:core -w backend`: **106/106 PASS** (13 наборов, без БД)
- `npm run test:unit -w backend`: **126/126 PASS** (13 наборов)
- `npm run test:e2e -w backend`: **130/130 PASS** (10 наборов, включая `calendar.e2e-spec.ts`)
- `npm run test -w frontend` (Vitest): **39/39 PASS** (4 набора, включая `calendar-utils.spec.ts`)
- `npm run test:e2e -w frontend` (Playwright): **9/9 PASS** (`49.8s`, включая `calendar.spec.ts`, `SC-003 = 519.5 ms < 2000 ms`, `SC-002 p95 = 39.1 ms < 1000 ms`)
- `npm run lint`, `npm run lint -w frontend`, `npm run build`: **PASS (0 ошибок, 0 предупреждений)**
