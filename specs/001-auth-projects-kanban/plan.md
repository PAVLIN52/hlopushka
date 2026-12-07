# Implementation Plan: Авторизация, проекты и канбан-доска

**Branch**: `001-auth-projects-kanban` (работа ведётся в `main`) | **Date**: 2026-11-23 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/001-auth-projects-kanban/spec.md`

## Summary

Первый инкремент MVP закладывает каркас монорепо и включает:
- регистрацию и вход;
- студии (организации) с руководителями и сотрудниками, проекты студии и подключение к ним
  сотрудников (без ролей в проекте; уточнение 2026-12-04, см. spec.md → Clarifications);
- канбан-доску из 6 фиксированных этапов с перетаскиванием карточек;
- правила переходов между этапами (паттерн State);
- личные undo/redo на сервере (паттерн Command поверх `LinkedList<T>`);
- синхронизацию доски через Socket.IO (паттерн Observer), а при обрыве соединения —
  опрос раз в минуту.

Здесь же появляется ООП-ядро: исключения, коллекции, итераторы, а также паттерны State,
Command, Factory Method, Observer и Singleton. Детали решений — в [research.md](research.md).

## Technical Context

**Language/Version**: TypeScript 5.x (strict), Node.js 24 LTS

**Primary Dependencies**:
- бэкенд: NestJS 11, Prisma 6, `@nestjs/websockets` + Socket.IO 4, `@nestjs/jwt`,
  argon2, class-validator, fractional-indexing;
- фронтенд: Next.js 15 (App Router), React 19, Tailwind CSS 4, shadcn/ui, @dnd-kit,
  TanStack Query 5, socket.io-client.

**Storage**: PostgreSQL 16. История undo/redo хранится в памяти процесса бэкенда.

**Testing**:
- Jest: юнит-тесты ядра и интеграционные тесты модулей через Supertest;
- Vitest + Testing Library: фронтенд;
- Playwright: сквозные сценарии.

**Target Platform**: Linux-контейнеры (arm64/amd64) через Docker Compose. Клиент —
настольный браузер.

**Project Type**: веб-приложение (монорепо: `backend` + `frontend` + `shared`)

**Performance Goals**:
- изменение доходит до других участников меньше чем за 2 с (p95);
- подтверждение перемещения карточки — меньше чем за 1 с (p95);
- доска с 200 задачами открывается меньше чем за 2 с.

**Constraints**:
- доска обновляется не реже раза в минуту, даже без живого соединения;
- история undo/redo — 50 шагов на пользователя и доску;
- один экземпляр бэкенда.

**Scale/Scope**: учебный проект — до ~50 пользователей, до ~20 проектов, до 200 задач на
доску. Примерно 9 экранов: вход, регистрация, создание студии, сотрудники студии, список
проектов студии, доска, карточка задачи, участники проекта, переключатель студий в шапке.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| # | Принцип | Как выполняется | До | После |
|---|---|---|---|---|
| I | Выделенное ООП-ядро | Всё из ООП-части лежит в `backend/src/core`. Socket.IO и логгер-адаптер — в `infrastructure`. Ядро не импортирует NestJS, Prisma и `modules`: абстрактная фабрика `TaskCreator<T extends ITaskLike>` в ядре, конкретные создатели и классы задач — в `modules/tasks/entities`; итераторы и команды работают через интерфейсы `ITaskLike` и `ITaskMover`. Юнит-тесты ядра запускаются без БД. ESLint запрещает импорты `@nestjs`, `@prisma` и `@/modules` в `core/**` | ✅ | ✅ (исправлено после /speckit-analyze) |
| II | Дженерики | `IRepository<T>` реализуют четыре репозитория (пользователи, студии, проекты, задачи). `LinkedList<T>` хранит историю команд. `PriorityQueue<T>` используется в `DeadlineIterator` для списка просроченных задач | ✅ | ✅ |
| III | Единая модель исключений | Иерархия `CustomException` + глобальный фильтр. Добавлены `ConflictException` (409) и `UnauthorizedException` (401, `AUTH_REQUIRED`) — это расширение иерархии, а не отступление от неё. `JwtAuthGuard` бросает только `UnauthorizedException` | ✅ | ✅ |
| IV | Освобождение ресурсов | `PrismaService.onModuleDestroy` → `$disconnect`. Gateway закрывает сокеты в `onApplicationShutdown`. `BoardsService.dispose()` останавливает таймер очистки историй и вызывается из `onModuleDestroy` | ✅ | ✅ |
| V | Паттерны по назначению | State — этапы; Command — undo/redo; Factory Method — типы задач; Observer — синхронизация доски; Singleton — логгер. Strategy и Proxy относятся к видео (инкременты 2 и 5) и здесь сознательно не появляются | ✅ | ✅ |
| VI | Итераторы | `IIterator<T>` + `StageIterator` (вперёд и назад) + `DeadlineIterator`. Коды `ITERATOR_EMPTY` и `ITERATOR_EXHAUSTED` | ✅ | ✅ |
| VII | Документируемость | UML классов и ER-диаграмма — в [data-model.md](data-model.md). Диаграмма последовательности — ниже. JSDoc на русском — обязательная часть задач в tasks.md | ✅ | ✅ |
| VIII | Структура файлов | Дерево ниже соответствует принципу VIII (v1.3.0): ни в одном модуле нет файлов сверх стандартного набора. Модуль `studios` (уточнение 2026-12-04) собран из того же набора; его guard, декоратор и `uuid.pipe` лежат в `common/`. У `users` нет контроллера и dto, у `boards` — репозитория, dto и entities: эти модули им не нужны, конституция это допускает | ✅ | ✅ |

**Итог:** нарушений нет, раздел Complexity Tracking не нужен. Первая версия плана нарушала
принципы I и VIII (фабрика в ядре зависела от модуля, состав модулей не совпадал); это
исправлено по итогам `/speckit-analyze` вместе с патчем конституции до v1.2.1. После
перехода на модель «студия» (конституция 1.3.0, 2026-12-04) проверка повторена: принципы
I–VIII выполняются, новых отступлений нет.

### Диаграмма последовательности: перемещение карточки (принцип VII)

```mermaid
sequenceDiagram
    actor Боря
    participant UI as Frontend (dnd-kit + TanStack Query)
    participant API as TasksController
    participant S as TasksService
    participant H as CommandHistory
    participant C as MoveTaskCommand
    participant St as TaskStageContext (State)
    participant R as TasksRepository
    participant Bus as BoardEventBus (Observer)
    participant WS as SocketBoardObserver
    actor Аня

    Боря->>UI: перетаскивает карточку в «Цвет»
    UI->>UI: оптимистично переносит карточку
    UI->>API: POST /tasks/:id/move {expectedVersion, toStage, beforeId}
    API->>S: move(user, projectId, dto)
    S->>S: проверка доступа (не участник и не руководитель → AccessDeniedException)
    S->>C: new MoveTaskCommand(from, to)
    S->>H: push(command)
    H->>C: execute()
    C->>St: transitionTo(COLOR)
    alt переход запрещён
        St-->>C: throw ValidationException(STAGE_TRANSITION_FORBIDDEN)
        C-->>API: исключение → фильтр → 400
        API-->>UI: 400 {code, allowed[]}
        UI->>UI: откат карточки + сообщение
    else переход разрешён
        C->>R: update(id, {stage, rank}, expectedVersion)
        alt версия устарела
            R-->>C: throw ConflictException
            C-->>API: 409 → UI перечитывает доску
        else успех
            R-->>C: task (version+1)
            S->>Bus: notify(task.moved)
            Bus->>WS: update(event)
            WS-->>Аня: emit в комнату project:{id}
            API-->>UI: 200 {task, history}
        end
    end
```

Отмена работает по той же цепочке: `POST /board/undo` → `CommandHistory.undo()` →
`MoveTaskCommand.undo()`. При этом проверяется `versionAfter` (FR-020).

## Project Structure

### Documentation (this feature)

```text
specs/001-auth-projects-kanban/
├── spec.md
├── plan.md              # этот файл
├── research.md          # Phase 0
├── data-model.md        # Phase 1: сущности + UML ядра
├── quickstart.md        # Phase 1: сценарии проверки
├── contracts/
│   ├── rest-api.md
│   └── realtime-events.md
├── checklists/requirements.md
└── tasks.md             # Phase 2 (/speckit-tasks)
```

### Source Code (repository root)

Структура строго по принципу VIII. Ниже перечислено только то, что появляется в этом
инкременте.

```text
/
├── docker-compose.yml            # postgres, backend, frontend
├── .env.example
├── package.json                  # workspaces
├── shared/src/
│   ├── enums.ts                  # StudioRole, Stage, TaskType, Priority
│   └── contracts/                # auth.ts, studios.ts, projects.ts, tasks.ts, board-events.ts
├── backend/
│   ├── prisma/                   # schema.prisma, migrations/, seed.ts
│   ├── src/
│   │   ├── core/
│   │   │   ├── exceptions/       # custom, not-found, validation, access-denied, conflict, unauthorized + error-codes + index.ts
│   │   │   ├── collections/      # repository.interface.ts, linked-list.ts, priority-queue.ts + index.ts
│   │   │   ├── iterators/        # iterator.interface.ts, stage.iterator.ts, deadline.iterator.ts + index.ts
│   │   │   └── patterns/
│   │   │       ├── state/        # stage.state.ts, preproduction.state.ts … delivery.state.ts, task-stage.context.ts
│   │   │       ├── command/      # command.interface.ts, move-task.command.ts, command-history.ts
│   │   │       ├── factory/      # task.creator.ts (абстрактный), task-creator.registry.ts
│   │   │       ├── observer/     # subject.interface.ts, observer.interface.ts, board-event-bus.ts
│   │   │       └── singleton/    # app.logger.ts
│   │   ├── infrastructure/
│   │   │   ├── prisma/           # prisma.service.ts, prisma.module.ts
│   │   │   ├── realtime/         # board.gateway.ts, socket-board.observer.ts
│   │   │   └── logger/           # nest-logger.adapter.ts, audit-log.observer.ts
│   │   ├── common/
│   │   │   ├── filters/          # custom-exception.filter.ts
│   │   │   ├── guards/           # jwt-auth.guard.ts, studio-access.guard.ts, project-access.guard.ts
│   │   │   ├── decorators/       # current-user, public, studio-access, project-access
│   │   │   └── pipes/            # validation.pipe.ts, uuid.pipe.ts
│   │   ├── modules/
│   │   │   ├── auth/             # module, controller, service, repository(refresh sessions), dto/, entities/
│   │   │   ├── users/            # module, service, repository, entities/
│   │   │   ├── studios/          # module, controller, service, repository, dto/, entities/ (студия и её сотрудники)
│   │   │   ├── projects/         # module, controller, service, repository, dto/, entities/ (включая участников проекта)
│   │   │   ├── boards/           # module, controller (board, undo, redo), service (история команд)
│   │   │   └── tasks/            # module, controller, service, repository, dto/, entities/ (Task + 6 наследников + 6 конкретных *.creator.ts)
│   │   ├── config/
│   │   ├── app.module.ts
│   │   └── main.ts
│   └── test/                     # e2e
├── frontend/src/
│   ├── app/                      # (auth)/login, (auth)/register, studios/new, studios/[studioId]/projects, studios/[studioId]/members, projects/[id]/board, projects/[id]/members
│   ├── components/
│   │   ├── ui/                   # shadcn
│   │   ├── kanban/               # kanban-board, kanban-column, task-card, task-dialog, connection-banner
│   │   ├── studios/              # studio-switcher, create-studio-form, studio-member-list, add-studio-member-dialog
│   │   └── projects/             # project-list, create-project-dialog, project-member-list, add-project-member-dialog
│   ├── features/
│   │   ├── auth/                 # use-session, api
│   │   ├── studios/              # use-studios, use-studio-members, api
│   │   ├── projects/             # use-projects, use-project-members, use-permissions, api
│   │   └── board/                # use-board, use-move-task, use-undo-redo, use-board-socket
│   └── lib/                      # api-client.ts, socket-client.ts, query-client.ts
└── docs/
    ├── uml/                      # диаграммы из data-model.md
    └── screenshots/001/
```

**Structure Decision**: веб-приложение в монорепо по принципу VIII.
- Студия — отдельный модуль `studios`: у неё своя таблица и свой состав (руководители и
  сотрудники). Участники проекта — часть агрегата «проект», поэтому живут в
  `modules/projects`. Проектам нужен сервис студий (кто руководитель), поэтому
  `projects` зависит от `studios`, но не наоборот: при удалении сотрудника из студии
  `studios` сам удаляет его участие в проектах в той же транзакции.
- `boards` — отдельный модуль. Он не хранит свою таблицу: собирает доску из задач и
  управляет историей команд.

## Complexity Tracking

Нарушений конституции нет.
