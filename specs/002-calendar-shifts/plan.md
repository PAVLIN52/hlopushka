# План реализации: Календарь и смены (`002-calendar-shifts`)

## 1. Constitution Check (соответствие принципам I–VIII)

| Принцип | Проверка |
|---|---|
| **I. Выделенное ООП-ядро** | `CalendarEventIterator` (`core/iterators/`) и `ICalendarExportStrategy` + реализации (`core/patterns/strategy/`) написаны на чистом TypeScript без импортов NestJS, Prisma, `ical-generator` и `nodemailer`. Тестируются без БД. |
| **II. Дженерики** | `CalendarEventIterator<T extends IChronologicalItem>` реализует `IIterator<T>`, `EventsRepository` реализует `IRepository<ProjectEventRecord>`. Нулевое использование `any`. |
| **III. Единая модель исключений** | Новые коды в `ErrorCode`: `EVENT_NOT_FOUND`, `EVENT_TIME_INVALID`, `CALENDAR_TOKEN_INVALID`. Все прикладные ошибки — `CustomException` и наследники. |
| **IV. Детерминированное освобождение ресурсов** | `SmtpCalendarInviteSender` реализует `dispose()` / `onModuleDestroy()` и закрывает транспорт `nodemailer.close()`. |
| **V. Паттерны по назначению** | **Strategy** (`ICalendarExportStrategy`: `IcsFeedExportStrategy`, `IcsInviteExportStrategy` для генерации RFC 5545 `.ics` без зависимости ядра от сторонних библиотек; а также `ICalendarInviteSender` в инфраструктуре), **Iterator** (`CalendarEventIterator`). |
| **VI. Итераторы с контрактом** | `CalendarEventIterator` реализует `hasNext()`, `next()`, `reset()`, `[Symbol.iterator]()` и выбрасывает `CustomException(ITERATOR_EXHAUSTED)` за границей коллекции. |
| **VII. Документируемость** | Русский JSDoc на всех публичных классах/методах ядра; UML и sequence-диаграммы ниже и в `docs/uml/` + `docs/sequence/`. |
| **VIII. Структура и порядок файлов** | Новые модули: `backend/src/modules/events/`, `backend/src/modules/calendar/`, инфраструктурный адаптер `backend/src/infrastructure/mail/`, общие типы `shared/src/contracts/calendar.ts`, фронтенд `frontend/src/features/calendar/`, `frontend/src/components/calendar/`, маршруты `projects/[id]/calendar` и `studios/[studioId]/calendar`. |

---

## 2. Фрагмент UML-диаграммы классов (ядро и модули)

```mermaid
classDiagram
    class IIterator~T~ {
        <<interface>>
        +hasNext() boolean
        +next() T
        +reset() void
    }

    class IChronologicalItem {
        <<interface>>
        +id: string
        +startAt: Date
        +endAt: Date
    }

    class CalendarEventIterator~T~ {
        -items: T[]
        -index: number
        +hasNext() boolean
        +next() T
        +reset() void
    }

    class ICalendarExportStrategy {
        <<interface>>
        +export(payload: ICalendarExportPayload) string
    }

    class IcsFeedExportStrategy {
        +export(payload: ICalendarExportPayload) string
    }

    class IcsInviteExportStrategy {
        +export(payload: ICalendarExportPayload) string
    }

    class CalendarExporter {
        -strategy: ICalendarExportStrategy
        +setStrategy(strategy: ICalendarExportStrategy) void
        +build(payload: ICalendarExportPayload) string
    }

    class ICalendarInviteSender {
        <<interface>>
        +sendInvite(payload: ICalendarInviteEmail) Promise~void~
        +dispose() void
    }

    class SmtpCalendarInviteSender {
        +sendInvite(payload: ICalendarInviteEmail) Promise~void~
        +dispose() void
    }

    class NoopCalendarInviteSender {
        +sendInvite(payload: ICalendarInviteEmail) Promise~void~
        +dispose() void
    }

    IIterator~T~ <|.. CalendarEventIterator~T~
    CalendarEventIterator~T~ ..> IChronologicalItem
    ICalendarExportStrategy <|.. IcsFeedExportStrategy
    ICalendarExportStrategy <|.. IcsInviteExportStrategy
    CalendarExporter o--> ICalendarExportStrategy
    ICalendarInviteSender <|.. SmtpCalendarInviteSender
    ICalendarInviteSender <|.. NoopCalendarInviteSender
```

---

## 3. Диаграмма последовательности: создание смены и подписка `webcal://`

```mermaid
sequenceDiagram
    actor Head as Руководитель (HEAD)
    participant UI as Next.js (/calendar)
    participant EventsCtrl as EventsController
    participant EventsSvc as EventsService
    participant DB as PostgreSQL (Prisma)
    participant Strategy as IcsInviteExportStrategy
    participant Mailer as ICalendarInviteSender
    actor Member as Участник (Apple/Google Calendar)
    participant CalCtrl as CalendarController
    participant FeedStrategy as IcsFeedExportStrategy

    Head->>UI: Создаёт смену и выбирает участников
    UI->>EventsCtrl: POST /api/projects/:id/events
    EventsCtrl->>EventsSvc: create(projectId, headId, dto)
    EventsSvc->>DB: Проверка членства участников + INSERT ProjectEvent + Participants
    DB-->>EventsSvc: ProjectEvent (sequence = 0)
    EventsSvc->>Strategy: export({ method: REQUEST, event })
    Strategy-->>EventsSvc: RFC 5545 .ics
    EventsSvc->>Mailer: sendInvite(participants, ics)
    EventsSvc-->>UI: 201 ProjectEventDto

    Member->>CalCtrl: GET /api/calendar/:token.ics
    CalCtrl->>DB: Поиск User по calendarToken + его смены (participants) + его дедлайны задач
    DB-->>CalCtrl: Смены и задачи пользователя
    CalCtrl->>FeedStrategy: export({ method: PUBLISH, items })
    FeedStrategy-->>CalCtrl: text/calendar (.ics)
    CalCtrl-->>Member: 200 OK (text/calendar; charset=utf-8)
```

---

## 4. Структура файлов (согласно принципу VIII)

- **База и контракты (`base`):**
  - `backend/prisma/schema.prisma`, `backend/prisma/migrations/20261207000000_calendar_events/migration.sql`, `backend/prisma/seed.ts`
  - `shared/src/enums.ts` (`RsvpStatus`, `RSVP_STATUS_LABELS`)
  - `shared/src/contracts/calendar.ts` + реэкспорт в `shared/src/index.ts`
  - `.env.example` (документированные опциональные переменные `SMTP_*` и `APP_PUBLIC_URL`)
- **ООП-ядро (`backend`):**
  - `backend/src/core/exceptions/error-codes.ts`
  - `backend/src/core/iterators/calendar-event.iterator.ts` + `calendar-event.iterator.spec.ts`
  - `backend/src/core/patterns/strategy/calendar-export.strategy.ts` + `ics-feed-export.strategy.ts` + `ics-invite-export.strategy.ts` + `calendar-exporter.ts` + `calendar-export.strategy.spec.ts` + `index.ts`
- **Инфраструктура и модули (`backend`):**
  - `backend/src/infrastructure/mail/calendar-invite-sender.interface.ts`, `smtp-calendar-invite.sender.ts`, `noop-calendar-invite.sender.ts`, `mail.module.ts`
  - `backend/src/modules/events/` (`events.module.ts`, `events.controller.ts`, `studio-calendar.controller.ts`, `events.service.ts`, `events.repository.ts`, `dto/`, `events.service.spec.ts`)
  - `backend/src/modules/calendar/` (`calendar.module.ts`, `calendar.controller.ts`, `calendar.service.ts`, `calendar.repository.ts`, `calendar.service.spec.ts`)
  - Обновление `ProjectsRepository.removeMember` и `StudiosRepository.removeMember` для каскадной очистки `ProjectEventParticipant`
  - E2E-тесты: `backend/test/calendar.e2e-spec.ts`
- **Фронтенд (`frontend`):**
  - `frontend/src/features/calendar/{api.ts,use-project-events.ts,use-studio-calendar.ts,use-calendar-subscription.ts,calendar-utils.ts,calendar-utils.spec.ts}`
  - `frontend/src/components/calendar/{calendar-view.tsx,event-dialog.tsx,calendar-subscribe-dialog.tsx}`
  - `frontend/src/app/projects/[id]/calendar/page.tsx` (+ вкладка в `projects/[id]/layout.tsx`)
  - `frontend/src/app/studios/[studioId]/calendar/page.tsx` (+ навигация в шапке студии)
  - Playwright: `frontend/e2e/calendar.spec.ts`

---

## 5. Complexity Tracking

Отступлений от принципов Конституции нет. Для генерации RFC 5545 `.ics` реализуется чистая, строго тестируемая стратегия в `backend/src/core/patterns/strategy/` без сторонних зависимостей (полное соответствие принципу I и V — ядро остаётся 100% независимым), а для SMTP-транспорта используется `nodemailer` строго в `backend/src/infrastructure/mail/` с детерминированным `dispose()` / `onModuleDestroy()`.
