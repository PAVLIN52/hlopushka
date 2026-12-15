# Задачи: Календарь и смены (`002-calendar-shifts`)

## Фаза 1 — Спецификация, БД и общие контракты (`base`, Issue `#48`)
- [x] `T201` Создать пакет `specs/002-calendar-shifts/{spec,plan,data-model,tasks,quickstart}.md` и отметить Этап 0 в `docs/roadmap.md`.
- [x] `T202` Обновить `backend/prisma/schema.prisma` (`RsvpStatus`, `ProjectEvent`, `ProjectEventParticipant`, `User.calendarToken`) и создать миграцию `20261207000000_calendar_events`.
- [x] `T203` Добавить демо-смены в `backend/prisma/seed.ts` (съёмка с Аней и Борей, скаут локации с Борей, продюсерский созвон с Аней).
- [x] `T204` Добавить `RsvpStatus` / `RSVP_STATUS_LABELS` в `shared/src/enums.ts` и контракты в `shared/src/contracts/calendar.ts`, обновить `.env.example` (`SMTP_*`, `APP_PUBLIC_API_URL`).

## Фаза 2 — ООП-ядро календаря (`backend`, Issue `#49`)
- [x] `T205` Добавить коды ошибок `EVENT_NOT_FOUND`, `EVENT_TIME_INVALID`, `CALENDAR_TOKEN_INVALID` в `backend/src/core/exceptions/error-codes.ts`.
- [x] `T206` Реализовать `CalendarEventIterator` (`IIterator<T>`) в `backend/src/core/iterators/calendar-event.iterator.ts` + юнит-тесты.
- [x] `T207` Реализовать паттерн Strategy (`ICalendarExportStrategy`, `IcsFeedExportStrategy`, `IcsInviteExportStrategy`, `CalendarExporter`) в `backend/src/core/patterns/strategy/` + юнит-тесты (RFC 5545, `allDay`, `SEQUENCE`, `REQUEST`/`CANCEL`, экранирование, folding).

## Фаза 3 — API событий проекта, RSVP и сводного календаря (`backend`, Issue `#50`)
- [x] `T208` Реализовать `EventsRepository`, `EventsService`, `EventsController` (`/projects/:id/events`, RSVP, `invite.ics`) и `StudioCalendarController` (`GET /studios/:studioId/calendar`).
- [x] `T209` Добавить очистку `ProjectEventParticipant` при удалении сотрудника из проекта (`ProjectsRepository.removeMember`) и студии (`StudiosRepository.removeMember`).
- [x] `T210` Написать юнит-тесты `events.service.spec.ts` и e2e-тесты CRUD, прав и RSVP в `backend/test/calendar.e2e-spec.ts`.

## Фаза 4 — Персональный `webcal://`-фид и SMTP-инвайты (`backend`, Issue `#51`)
- [x] `T211` Реализовать `ICalendarInviteSender` (`SmtpCalendarInviteSender` на `nodemailer` с `dispose()`/`onModuleDestroy` + `NoopCalendarInviteSender`) в `backend/src/infrastructure/mail/`.
- [x] `T212` Реализовать `CalendarRepository`, `CalendarService`, `CalendarController` (`GET /calendar/subscription`, `POST /calendar/subscription/rotate`, публичный `GET /calendar/:token.ics` с `@nestjs/throttler` и строгой фильтрацией «только привязанные смены и назначенные дедлайны»).
- [x] `T213` Подключить рассылку `REQUEST`/`CANCEL` инвайтов из `EventsService` и добавить юнит-/e2e-тесты фида, ротации токена и прав доступа.

## Фаза 5 — Интерфейс календаря (`frontend`, Issue `#52`)
- [x] `T214` Создать API-клиент и хуки TanStack Query в `frontend/src/features/calendar/` + утилиты календаря и Vitest-тесты (`calendar-utils.spec.ts`).
- [x] `T215` Реализовать компоненты `CalendarView` (Месяц / Неделя / Список, дедлайны задач, фильтр проектов), `EventDialog` (создание/редактирование/удаление для `HEAD`, просмотр + RSVP + «Скачать .ics» для `MEMBER`) и `CalendarSubscribeDialog` (`webcal://`, копирование, инструкция Apple/Google, перевыпуск токена).
- [x] `T216` Добавить маршруты `/projects/[id]/calendar` (вкладка «Календарь» в `ProjectLayout`) и `/studios/[studioId]/calendar` (вкладка в навигации студии).

## Фаза 6 — E2E, документация и релиз (`documentation`, Issue `#53`)
- [x] `T217` Добавить Playwright e2e-сценарии `frontend/e2e/calendar.spec.ts` и снять проверенные скриншоты в `docs/screenshots/002/`.
- [x] `T218` Обновить `docs/uml/core-classes.md`, добавить `docs/sequence/calendar-sync.md` и зафиксировать прогон `quickstart.md`.
- [x] `T219` Прогнать полный набор проверок (`test:core`, `test:unit`, `test:e2e`, Vitest, Playwright, lint, build) и открыть PR `develop → main`.
