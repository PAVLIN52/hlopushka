# Диаграмма последовательности: смены, RSVP и синхронизация с внешними календарями (`002-calendar-shifts`)

Диаграмма отражает ключевые сценарии инкремента `002`: создание/обновление съёмочной смены с генерацией RFC 5545 `.ics` через паттерн **Strategy**, ответ участника (RSVP), персональную подписку `webcal://` с изоляцией данных и перевыпуск токена.

```mermaid
sequenceDiagram
    actor Head as Руководитель (HEAD)
    participant UI as Next.js (/calendar)
    participant EventsCtrl as EventsController
    participant EventsSvc as EventsService
    participant EventsRepo as EventsRepository (Prisma)
    participant Strategy as CalendarExporter + Strategy
    participant Mailer as ICalendarInviteSender
    actor Member as Участник (MEMBER)
    participant CalCtrl as CalendarController
    participant CalSvc as CalendarService

    rect rgb(238, 244, 255)
        Note over Head,Mailer: 1. Создание смены и отправка .ics-приглашения (METHOD:REQUEST)
        Head->>UI: Создаёт смену и отмечает участников
        UI->>EventsCtrl: POST /api/projects/:id/events
        EventsCtrl->>EventsSvc: create(projectId, headId, dto)
        EventsSvc->>EventsRepo: Проверка участников проекта + INSERT ProjectEvent (sequence=0)
        EventsRepo-->>EventsSvc: ProjectEventRecord
        EventsSvc->>Strategy: build({ method: REQUEST, event })
        Strategy-->>EventsSvc: RFC 5545 .ics
        EventsSvc->>Mailer: sendInvite(participants, ics)
        EventsSvc-->>UI: 201 ProjectEventDto
    end

    rect rgb(240, 253, 244)
        Note over Member,EventsRepo: 2. Ответ участника (RSVP)
        Member->>UI: Нажимает «Пойду» в диалоге смены
        UI->>EventsCtrl: PATCH /api/projects/:id/events/:eventId/rsvp
        EventsCtrl->>EventsSvc: updateRsvp(projectId, eventId, memberId, ACCEPTED)
        EventsSvc->>EventsRepo: UPDATE ProjectEventParticipant (rsvpStatus=ACCEPTED)
        EventsRepo-->>EventsSvc: ProjectEventRecord
        EventsSvc-->>UI: 200 ProjectEventDto
    end

    rect rgb(255, 251, 235)
        Note over Member,CalSvc: 3. Персональная подписка Apple / Google Calendar (webcal://)
        Member->>UI: Открывает «Подключить календарь»
        UI->>CalCtrl: GET /api/calendar/subscription
        CalCtrl->>CalSvc: getSubscription(memberId)
        CalSvc-->>UI: 200 { feedUrl, webcalUrl }

        Member->>CalCtrl: GET /api/calendar/:token.ics (без cookie, ThrottlerGuard)
        CalCtrl->>CalSvc: buildUserFeedIcs(tokenFile)
        CalSvc->>EventsRepo: Смены с участием userId + дедлайны задач с assigneeId=userId
        CalSvc->>Strategy: build({ method: PUBLISH, events + deadlines })
        Strategy-->>CalSvc: RFC 5545 .ics (отсортировано через CalendarEventIterator)
        CalSvc-->>Member: 200 text/calendar; charset=utf-8 (Cache-Control: no-store)
    end
```
