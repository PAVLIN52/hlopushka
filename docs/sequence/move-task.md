# Диаграмма последовательности: перемещение задачи на канбан-доске

Документ описывает сквозной сценарий обработки запроса `POST /api/projects/:id/tasks/:taskId/move` — от перетаскивания карточки в браузере до сохранения в PostgreSQL, фиксации в личной истории команд (`undo`/`redo`) и синхронизации всех подключённых участников через Socket.IO (принцип VII конституции проекта).

## Участники потока

1. **Фронтенд** — компонент `KanbanBoard` (`@dnd-kit`) и хук `useMoveTask` (`TanStack Query`), который оптимистично обновляет кеш доски до ответа сервера и выполняет откат при ошибке.
2. **Контроль доступа** — `ProjectAccessGuard` (`@ProjectAccess(ProjectAction.MOVE_TASKS)`), проверяющий членство в проекте (или роль `HEAD` в студии) и право `MOVE_TASKS`.
3. **HTTP-контроллер и сервис доски** — `TaskMoveController.move()` делегирует перенос в `BoardsService.moveTask()`, который создаёт `MoveTaskCommand` и запускает её через личную `CommandHistory` пользователя.
4. **Паттерн Command** — `CommandHistory.execute()` и `MoveTaskCommand.execute()`, запоминающая исходную и целевую позицию (`stage`, `rank`) и версии задачи (`versionBefore`, `versionAfter`).
5. **Бизнес-логика и паттерн State** — `TasksService.moveTask()` (реализует `ITaskMover`) передаёт в репозиторий валидатор `new TaskStageContext(from).transitionTo(toStage)` для 4-колоночной модели этапов: `TODO` («Сделать»), `IN_PROGRESS` («В процессе»), `DONE` («Готово») и `REVISIONS` («На правки»). Например, разрешены переходы `TODO → IN_PROGRESS`, `IN_PROGRESS → DONE`, `DONE → REVISIONS`, `REVISIONS → IN_PROGRESS`, а прямой перескок `TODO → DONE` (как и прямой откат `DONE → TODO`) запрещён.
6. **Хранилище** — `TasksRepository.moveWithSnapshot()` внутри транзакции Prisma блокирует размещение проекта (`FOR NO KEY UPDATE`), сверяет `expectedVersion`, запускает проверку `TaskStageContext`, вычисляет новый ранг с помощью `fractional-indexing` (`generateKeyBetween`) и атомарно увеличивает `version`.
7. **Паттерн Observer и realtime** — `BoardEventBus.notify()` параллельно уведомляет `SocketBoardObserver` (рассылка в комнату `project:{id}` через `BoardGateway`) и `AuditLogObserver` (запись JSON-события в Singleton `AppLogger`).

---

## Диаграмма последовательности (`POST /api/projects/:id/tasks/:taskId/move`)

```mermaid
sequenceDiagram
    actor User as Пользователь
    participant UI as KanbanBoard / useMoveTask
    participant Guard as ProjectAccessGuard
    participant Ctrl as TaskMoveController
    participant BS as BoardsService
    participant Hist as CommandHistory
    participant Cmd as MoveTaskCommand
    participant TS as TasksService
    participant Repo as TasksRepository (Prisma)
    participant State as TaskStageContext (State)
    participant Bus as BoardEventBus (Observer)
    participant SockObs as SocketBoardObserver
    participant AuditObs as AuditLogObserver
    participant GW as BoardGateway (Socket.IO)
    actor Clients as Другие клиенты (useBoardSocket)

    User->>UI: перетаскивает карточку (например, TODO -> IN_PROGRESS или TODO -> DONE)
    UI->>UI: onMutate -> applyOptimisticMove()
    UI->>Guard: POST /api/projects/:id/tasks/:taskId/move {expectedVersion, toStage, beforeId, afterId}

    Guard->>Guard: canActivate() -> resolveMembership() + can(role, MOVE_TASKS)
    alt нет доступа или проект не найден
        Guard-->>UI: 403 PROJECT_ACCESS_DENIED / ROLE_FORBIDDEN или 404 PROJECT_NOT_FOUND
        UI->>UI: onError -> откат кеша доски + toast
    else доступ подтверждён
        Guard->>Ctrl: move(projectId, taskId, user, dto)
        Ctrl->>BS: moveTask(projectId, taskId, user.id, dto)
        BS->>Cmd: new MoveTaskCommand(tasksService, params)
        BS->>Hist: execute(command)
        Hist->>Cmd: execute()
        Cmd->>TS: moveTask(params)

        TS->>Repo: moveWithSnapshot(taskId, data, validate)
        Note over Repo: prisma.$transaction -> lockProjectPlacement (FOR NO KEY UPDATE) + readAtVersion(expectedVersion)

        opt версия устарела на первой попытке
            Repo-->>TS: throw ConflictException (TASK_VERSION_CONFLICT)
            TS->>Repo: findInProject(projectId, taskId)
            Repo-->>TS: актуальная задача (current.version)
            TS->>Repo: повтор moveWithSnapshot(taskId, current.version, validate)
        end

        alt версия снова не совпала (параллельная запись)
            Repo-->>TS: throw ConflictException (TASK_VERSION_CONFLICT)
            TS-->>Cmd: ConflictException
            Cmd-->>Hist: ConflictException (команда не пишется в историю)
            Hist-->>Ctrl: ConflictException -> CustomExceptionFilter
            Ctrl-->>UI: 409 {code: TASK_VERSION_CONFLICT, message, value}
            UI->>UI: onError -> откат кеша + toast + invalidateQueries(board)
        else версия совпала
            Repo->>State: new TaskStageContext(from).transitionTo(toStage)
            alt переход между этапами запрещён (например, TODO -> DONE)
                State-->>Repo: throw ValidationException (STAGE_TRANSITION_FORBIDDEN, allowed: [IN_PROGRESS])
                Note over Repo: откат транзакции Prisma
                Repo-->>TS: ValidationException
                TS-->>Cmd: ValidationException
                Cmd-->>Hist: ValidationException (команда не пишется в историю)
                Hist-->>Ctrl: ValidationException -> CustomExceptionFilter
                Ctrl-->>UI: 400 {code: STAGE_TRANSITION_FORBIDDEN, value: {from: TODO, to: DONE, allowed: [IN_PROGRESS]}}
                UI->>UI: onError -> откат карточки + toast с допустимыми этапами
            else переход разрешён (например, TODO -> IN_PROGRESS, IN_PROGRESS -> DONE/REVISIONS)
                State-->>Repo: ok
                Repo->>Repo: calculateRank() -> generateKeyBetween(prevRank, nextRank)
                Repo->>Repo: writeAtVersion(stage, rank, version + 1)
                Repo-->>TS: IMovedTaskRecord {task, before, versionBefore}

                TS->>Bus: notify(BoardEvent task.moved)
                par рассылка по WebSocket
                    Bus->>SockObs: update(event)
                    SockObs->>GW: publish(event)
                    GW-->>Clients: emit task.moved в комнату project:{id}
                and журнал аудита
                    Bus->>AuditObs: update(event)
                    AuditObs->>AuditObs: AppLogger.getInstance().log(JSON)
                end

                TS-->>Cmd: MovedTaskSnapshot {task, before, versionBefore}
                Cmd->>Cmd: сохраняет before, after, versionBefore, versionAfter
                Cmd-->>Hist: TaskDto
                Hist->>Hist: removeAfter(cursor), append(command), лимит 50
                Hist-->>BS: TaskDto
                BS-->>Ctrl: {task, history: {canUndo, canRedo}}
                Ctrl-->>UI: 200 OK {task, history}
                UI->>UI: onSuccess -> applyServerMove() (обновление rank, version, history)
            end
        end
    end
```

---

## Примечание об отмене и повторе (`undo` / `redo`)

Запросы `POST /api/projects/:id/board/undo` и `POST /api/projects/:id/board/redo` обрабатываются через `BoardsController` → `BoardsService.undo()` / `redo()` → `CommandHistory.undo()` / `redo()` → `MoveTaskCommand.undo()` / `execute()`:

- Вместо `moveTask()` вызывается `TasksService.restoreTaskPlacement()` → `TasksRepository.restoreWithVersion()`, который восстанавливает сохранённый `stage` и `rank`, проверяет переход через `TaskStageContext` и **не повторяет** запись при расхождении версии.
- Если карточку успел изменить другой участник, сервер возвращает `409 Conflict` (`TASK_VERSION_CONFLICT`), а `CommandHistory` удаляет устаревшую команду из списка.
- После успешного `undo`/`redo` `CommandHistory.propagateVersionChange()` обновляет ожидаемые версии у соседних команд по той же задаче, а `TasksService` публикует событие `task.moved` в `BoardEventBus`.
