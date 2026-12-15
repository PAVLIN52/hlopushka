# UML-диаграммы классов ООП-ядра («Хлопушка»)

Документ содержит проверенные по исходному коду UML-диаграммы классов ООП-ядра (`backend/src/core/`), подготовленные для отчёта (принцип VII конституции проекта).

## Архитектурные принципы ООП-ядра

В соответствии с **Принципом I** (выделенное ООП-ядро) и **Принципом VIII** (структура файлов) все базовые абстракции, исключения, обобщённые коллекции, итераторы и паттерны проектирования изолированы в `backend/src/core/`:

- Ядро **не зависит** от NestJS (`@nestjs/*`), Prisma (`@prisma/*`), Socket.IO и модулей предметной области (`@/modules/*`); ограничение контролируется правилом ESLint для `backend/src/core/**`.
- Все юнит-тесты ядра запускаются изолированно, без подключения к базе данных и без поднятия DI-контейнера.
- Инфраструктурные адаптеры (`backend/src/infrastructure/`) и прикладные модули (`backend/src/modules/`) зависят от ядра, реализуя его интерфейсы (`IRepository`, `IObserver`, `ITaskMover`, `ITaskLike`) и расширяя его абстрактные классы (`TaskCreator`).

---

## 1. Иерархия исключений (`backend/src/core/exceptions`)

Все прикладные ошибки выбрасываются как `CustomException` или один из пяти его наследников с машиночитаемым кодом из `ErrorCodes` (`backend/src/core/exceptions/error-codes.ts`). Единственная точка преобразования исключений в HTTP-ответ `{ code, message, value }` — глобальный фильтр `CustomExceptionFilter` (`backend/src/common/filters/custom-exception.filter.ts`).

```mermaid
classDiagram
    class Error {
        +string name
        +string message
        +string? stack
    }

    class CustomException {
        +unknown value
        +string code
        +CustomException(message: string, value: unknown, code: string)
    }

    class NotFoundException
    class ValidationException
    class AccessDeniedException
    class ConflictException
    class UnauthorizedException

    Error <|-- CustomException
    CustomException <|-- NotFoundException
    CustomException <|-- ValidationException
    CustomException <|-- AccessDeniedException
    CustomException <|-- ConflictException
    CustomException <|-- UnauthorizedException
```

| Класс исключения | HTTP-статус в `CustomExceptionFilter` | Примеры кодов из `ErrorCodes` |
|---|---|---|
| `UnauthorizedException` | `401 Unauthorized` | `AUTH_REQUIRED` |
| `ValidationException` | `400 Bad Request` | `VALIDATION`, `TASK_VALIDATION`, `STAGE_TRANSITION_FORBIDDEN`, `NOTHING_TO_UNDO`, `NOTHING_TO_REDO`, `QUEUE_EMPTY`, `UNKNOWN_TASK_TYPE`, `LAST_HEAD` |
| `AccessDeniedException` | `403 Forbidden` | `AUTH_INVALID_CREDENTIALS`, `STUDIO_ACCESS_DENIED`, `PROJECT_ACCESS_DENIED`, `ROLE_FORBIDDEN` |
| `NotFoundException` | `404 Not Found` | `USER_NOT_FOUND`, `STUDIO_NOT_FOUND`, `PROJECT_NOT_FOUND`, `MEMBER_NOT_FOUND`, `TASK_NOT_FOUND` |
| `ConflictException` | `409 Conflict` | `TASK_VERSION_CONFLICT` |
| `CustomException` (базовый) | `500 Internal Server Error` | `ITERATOR_EMPTY`, `ITERATOR_EXHAUSTED` |

---

## 2. Коллекции, итераторы и обобщённый репозиторий (`backend/src/core/collections`, `backend/src/core/iterators`)

Обобщённый интерфейс `IRepository<T, TCreate, TUpdate>` реализуют все репозитории модулей: `UsersRepository`, `AuthRepository`, `StudiosRepository`, `ProjectsRepository` и `TasksRepository`.

Коллекции `LinkedList<T>` (двусвязный список на узлах `ListNode<T>`) и `PriorityQueue<T>` (бинарная куча) реализуют **Принцип II** (дженерики). Все итераторы реализуют `IIterator<T>` (**Принцип VI**) и используют единую проверку границ `assertCanAdvance`, выбрасывая `CustomException` с кодами `ITERATOR_EMPTY` и `ITERATOR_EXHAUSTED`. `StageIterator` обходит 4 этапа производства (`TODO`, `IN_PROGRESS`, `DONE`, `REVISIONS`) вперёд или назад, а `DeadlineIterator` отбирает незавершённые просроченные задачи через `isTaskOverdue()` (`stage !== Stage.DONE` и `deadline < now`) и выдаёт их от самого раннего дедлайна с помощью `PriorityQueue`.

```mermaid
classDiagram
    class IRepository~T, TCreate, TUpdate~ {
        <<interface>>
        +findById(id: string) Promise~T?~
        +create(data: TCreate) Promise~T~
        +update(id: string, data: TUpdate) Promise~T~
        +delete(id: string) Promise~void~
    }

    class ListNode~T~ {
        +T value
        +ListNode~T~? next
        +ListNode~T~? prev
        +ListNode(value: T)
    }

    class LinkedList~T~ {
        -ListNode~T~? head
        -ListNode~T~? tail
        -number length
        +number size
        +ListNode~T~? first
        +ListNode~T~? last
        +isEmpty() boolean
        +append(value: T) ListNode~T~
        +removeFirst() T
        +remove(node: ListNode~T~) void
        +removeAfter(node: ListNode~T~?) number
        +toArray() T[]
        +iterator() IIterator~T~
    }

    class LinkedListIterator~T~ {
        -LinkedList~T~ list
        -ListNode~T~? current
        +hasNext() boolean
        +next() T
        +reset() void
    }

    class PriorityQueue~T~ {
        -T[] heap
        -Comparator~T~ compare
        +number size
        +PriorityQueue(compare: Comparator~T~, items: Iterable~T~)
        +isEmpty() boolean
        +enqueue(item: T) void
        +dequeue() T
        +peek() T
        -siftUp(index: number) void
        -siftDown(index: number) void
    }

    class IIterator~T~ {
        <<interface>>
        +hasNext() boolean
        +next() T
        +reset() void
    }

    class ITaskLike {
        <<interface>>
        +string id
        +TaskType type
        +Stage stage
        +Date? deadline
    }

    class StageIterator {
        -number startIndex
        -number step
        -number cursor
        +StageIterator(start: Stage, direction: StageDirection)
        +hasNext() boolean
        +next() Stage
        +reset() void
    }

    class DeadlineIterator {
        -IDeadlineEntry[] entries
        -PriorityQueue~IDeadlineEntry~ queue
        +DeadlineIterator(tasks: ITaskLike[], now: Date)
        +hasNext() boolean
        +next() ITaskLike
        +reset() void
        -createQueue() PriorityQueue~IDeadlineEntry~
    }

    LinkedList~T~ *-- ListNode~T~ : содержит узлы
    IIterator~T~ <|.. LinkedListIterator~T~
    LinkedList~T~ ..> LinkedListIterator~T~ : создаёт
    IIterator~T~ <|.. StageIterator
    IIterator~T~ <|.. DeadlineIterator
    DeadlineIterator *-- PriorityQueue~T~ : сортирует по дедлайну
    DeadlineIterator ..> ITaskLike : фильтрует просроченные (stage != DONE)
```

---

## 3. Паттерны проектирования (`backend/src/core/patterns`)

### 3.1 Singleton (`AppLogger`) и Observer (`ISubject`, `IObserver`, `BoardEventBus`)

`AppLogger` реализован как ленивый Singleton с закрытым конструктором и подменяемым выводом `LogSink` для тестирования. `BoardEventBus` реализует `ISubject<BoardEvent>`, рассылает события параллельно всем подписчикам и изолирует сбои каждого наблюдателя, логируя ошибки в `AppLogger`. Конкретные наблюдатели (`SocketBoardObserver`, `AuditLogObserver`) и адаптер логгера (`NestLoggerAdapter`) вынесены в `backend/src/infrastructure/`.

```mermaid
classDiagram
    class AppLogger {
        -AppLogger? instance$
        -LogSink? sink
        -AppLogger()
        +getInstance()$ AppLogger
        +setSink(sink: LogSink?) void
        +log(message: string, context: string?) void
        +warn(message: string, context: string?) void
        +error(message: string, context: string?, trace: string?) void
        +debug(message: string, context: string?) void
        -write(level: LogLevel, message: string, context: string?) void
        -emit(line: string, level: LogLevel) void
    }

    class ISubject~E~ {
        <<interface>>
        +subscribe(observer: IObserver~E~) void
        +unsubscribe(observer: IObserver~E~) void
        +notify(event: E) Promise~void~
    }

    class IObserver~E~ {
        <<interface>>
        +update(event: E) Promise~void~
    }

    class BoardEventBus {
        -Set observers
        -AppLogger logger
        +subscribe(observer: IObserver~BoardEvent~) void
        +unsubscribe(observer: IObserver~BoardEvent~) void
        +notify(event: BoardEvent) Promise~void~
    }

    class SocketBoardObserver {
        <<infrastructure>>
        -BoardEventBus events
        -BoardGateway gateway
        +onModuleInit() void
        +onModuleDestroy() void
        +update(event: BoardEvent) Promise~void~
    }

    class AuditLogObserver {
        <<infrastructure>>
        -AppLogger logger
        -BoardEventBus events
        +onModuleInit() void
        +onModuleDestroy() void
        +update(event: BoardEvent) void
    }

    class NestLoggerAdapter {
        <<infrastructure>>
        -AppLogger logger
        +log(message: unknown, context: string?) void
        +warn(message: unknown, context: string?) void
        +error(message: unknown, trace: string?, context: string?) void
        +debug(message: unknown, context: string?) void
        +verbose(message: unknown, context: string?) void
    }

    ISubject~E~ <|.. BoardEventBus
    BoardEventBus o-- IObserver~E~ : уведомляет
    BoardEventBus --> AppLogger : getInstance()
    IObserver~E~ <|.. SocketBoardObserver
    IObserver~E~ <|.. AuditLogObserver
    AuditLogObserver --> AppLogger : getInstance()
    NestLoggerAdapter --> AppLogger : getInstance()
```

---

### 3.2 Factory Method (`TaskCreator`, `TaskCreatorRegistry`)

В ядре (`backend/src/core/patterns/factory/`) находятся только абстрактный создатель `TaskCreator<T, TData>` и реестр `TaskCreatorRegistry<T, TData>`. Шаблонный метод `create()` подставляет этап через `resolveStage()` и делегирует инстанцирование подкласса фабричному методу `createTask()`. Конкретные создатели и сущности задач расположены в `backend/src/modules/tasks/entities/` и регистрируются в `TasksService.onModuleInit()`.

```mermaid
classDiagram
    class ITaskLike {
        <<interface>>
        +string id
        +TaskType type
        +Stage stage
        +Date? deadline
    }

    class TaskCreator~T, TData~ {
        <<abstract>>
        +create(data: TaskCreatorData) T
        +resolveStage(stage: Stage?) Stage
        #createTask(data: TData)* T
        #defaultStage()* Stage
    }

    class TaskCreatorRegistry~T, TData~ {
        -Map creators
        +register(type: TaskType, creator: TaskCreator) void
        +get(type: TaskType) TaskCreator
    }

    class Task {
        <<abstract>>
        +ITaskData data
        +string id
        +TaskType type
        +Stage stage
        +Date? deadline
        +isOverdue(now: Date) boolean
        +toDto(now: Date) TaskDto
    }

    class ShootingTaskCreator {
        <<modules>>
        #createTask(data: ITaskData) Task
        #defaultStage() Stage
    }

    class EditingTaskCreator {
        <<modules>>
        #createTask(data: ITaskData) Task
        #defaultStage() Stage
    }

    class ColorTaskCreator {
        <<modules>>
        #createTask(data: ITaskData) Task
        #defaultStage() Stage
    }

    class SoundTaskCreator {
        <<modules>>
        #createTask(data: ITaskData) Task
        #defaultStage() Stage
    }

    class GraphicsTaskCreator {
        <<modules>>
        #createTask(data: ITaskData) Task
        #defaultStage() Stage
    }

    class OtherTaskCreator {
        <<modules>>
        #createTask(data: ITaskData) Task
        #defaultStage() Stage
    }

    TaskCreatorRegistry o-- TaskCreator : хранит по TaskType
    TaskCreator ..> ITaskLike : создаёт
    ITaskLike <|.. Task
    TaskCreator <|-- ShootingTaskCreator
    TaskCreator <|-- EditingTaskCreator
    TaskCreator <|-- ColorTaskCreator
    TaskCreator <|-- SoundTaskCreator
    TaskCreator <|-- GraphicsTaskCreator
    TaskCreator <|-- OtherTaskCreator
    ShootingTaskCreator ..> Task : ShootingTask
    EditingTaskCreator ..> Task : EditingTask
    ColorTaskCreator ..> Task : ColorTask
    SoundTaskCreator ..> Task : SoundTask
    GraphicsTaskCreator ..> Task : GraphicsTask
    OtherTaskCreator ..> Task : OtherTask
```

Этапы по умолчанию для конкретных создателей (если этап не указан явно при создании карточки — все создатели возвращают `Stage.TODO` «Сделать»):

| Создатель | Подкласс задачи | `defaultStage()` |
|---|---|---|
| `ShootingTaskCreator` | `ShootingTask` | `Stage.TODO` |
| `EditingTaskCreator` | `EditingTask` | `Stage.TODO` |
| `ColorTaskCreator` | `ColorTask` | `Stage.TODO` |
| `SoundTaskCreator` | `SoundTask` | `Stage.TODO` |
| `GraphicsTaskCreator` | `GraphicsTask` | `Stage.TODO` |
| `OtherTaskCreator` | `OtherTask` | `Stage.TODO` |

---

### 3.3 State (`StageState`, `TaskStageContext`)

Паттерн State инкапсулирует правила переходов между 4 этапами канбан-доски: `TODO` («Сделать»), `IN_PROGRESS` («В процессе»), `DONE` («Готово») и `REVISIONS` («На правки»). Базовый абстрактный класс `StageState` вычисляет доступные переходы в `allowedTransitions()` с помощью `StageIterator` в обоих направлениях (`backward` и `forward`), фильтруя целевые колонки через абстрактный метод `canMoveTo(target: Stage)`, который реализует каждое конкретное состояние. Метод `canTransitionTo(target: Stage)` дополнительно допускает перестановку карточки внутри её текущей колонки (`target === this.stage`). При нарушении правил `TaskStageContext.transitionTo(to: Stage)` выбрасывает `ValidationException` с кодом `STAGE_TRANSITION_FORBIDDEN` и контекстом `{ from, to, allowed }`.

| Класс состояния | Этап (`stage`) | Допустимые переходы (`canMoveTo`) |
|---|---|---|
| `TodoState` | `TODO` («Сделать») | только `IN_PROGRESS` |
| `InProgressState` | `IN_PROGRESS` («В процессе») | `TODO`, `DONE`, `REVISIONS` |
| `DoneState` | `DONE` («Готово») | `IN_PROGRESS`, `REVISIONS` |
| `RevisionsState` | `REVISIONS` («На правки») | `TODO`, `IN_PROGRESS`, `DONE` |

```mermaid
classDiagram
    class StageState {
        <<abstract>>
        +Stage stage
        +allowedTransitions() Stage[]
        +canTransitionTo(target: Stage) boolean
        #canMoveTo(target: Stage)* boolean
    }

    class TodoState {
        +Stage stage
        #canMoveTo(target: Stage) boolean
    }

    class InProgressState {
        +Stage stage
        #canMoveTo(target: Stage) boolean
    }

    class DoneState {
        +Stage stage
        #canMoveTo(target: Stage) boolean
    }

    class RevisionsState {
        +Stage stage
        #canMoveTo(target: Stage) boolean
    }

    class TaskStageContext {
        -StageState state
        +TaskStageContext(stage: Stage)
        +current() Stage
        +transitionTo(to: Stage) void
    }

    class StageIterator {
        +hasNext() boolean
        +next() Stage
        +reset() void
    }

    StageState <|-- TodoState
    StageState <|-- InProgressState
    StageState <|-- DoneState
    StageState <|-- RevisionsState
    TaskStageContext o-- StageState : текущее состояние
    StageState ..> StageIterator : обходит этапы
```

---

### 3.4 Command (`ICommand`, `MoveTaskCommand`, `CommandHistory`)

Паттерн Command обеспечивает обратимое перемещение карточек (личный `undo`/`redo` на сервере с глубиной до `DEFAULT_MAX_HISTORY = 50` шагов). `CommandHistory<T>` хранит команды в двусвязном списке `LinkedList<ICommand<T>>` с курсором `ListNode`, обрезает хвост повторов при новом действии и синхронизирует ожидаемые версии между соседними командами через `lastTransition()` и `onSiblingVersionChanged()`.

Для соблюдения **Принципа I** команда `MoveTaskCommand` взаимодействует с прикладным слоем через интерфейс `ITaskMover`, который реализует `TasksService` (`backend/src/modules/tasks/tasks.service.ts`).

```mermaid
classDiagram
    class ICommand~T~ {
        <<interface>>
        +execute() Promise~T~
        +undo() Promise~T~
        +lastTransition() CommandVersionTransition?
        +onSiblingVersionChanged(targetId: string, fromVersion: number, toVersion: number) void
    }

    class ITaskMover {
        <<interface>>
        +moveTask(params: MoveTaskParams) Promise~MovedTaskSnapshot~
        +restoreTaskPlacement(params: RestoreTaskPlacementParams) Promise~TaskDto~
    }

    class MoveTaskCommand {
        -ITaskMover mover
        -MoveTaskParams params
        -TaskPlacement? before
        -TaskPlacement? after
        -number? versionBefore
        -number? versionAfter
        -CommandVersionTransition? transition
        +MoveTaskCommand(mover: ITaskMover, params: MoveTaskParams)
        +execute() Promise~TaskDto~
        +undo() Promise~TaskDto~
        +lastTransition() CommandVersionTransition?
        +onSiblingVersionChanged(targetId: string, fromVersion: number, toVersion: number) void
    }

    class CommandHistory~T~ {
        -LinkedList commands
        -ListNode? cursor
        -number maxSize
        +number size
        +CommandHistory(maxSize: number)
        +canUndo() boolean
        +canRedo() boolean
        +state() CommandHistoryState
        +execute(command: ICommand) Promise~T~
        +undo() Promise~T~
        +redo() Promise~T~
        +clear() void
        -propagateVersionChange(command: ICommand) void
    }

    class LinkedList~T~ {
        +append(value: T) ListNode~T~
        +remove(node: ListNode~T~) void
        +removeFirst() T
        +removeAfter(node: ListNode~T~?) number
    }

    class TasksService {
        <<modules>>
        +moveTask(params: MoveTaskParams) Promise~MovedTaskSnapshot~
        +restoreTaskPlacement(params: RestoreTaskPlacementParams) Promise~TaskDto~
    }

    ICommand~T~ <|.. MoveTaskCommand
    MoveTaskCommand --> ITaskMover : делегирует перенос
    ITaskMover <|.. TasksService
    CommandHistory~T~ *-- LinkedList~T~ : хранит журнал
    CommandHistory~T~ o-- ICommand~T~ : выполняет и отменяет
```

---

## 7. Итератор хронологии и паттерн Strategy для экспорта календаря (`backend/src/core/iterators/calendar-event.iterator.ts`, `backend/src/core/patterns/strategy`)

В инкременте `002-calendar-shifts` доменное ядро расширено двумя компонентами (без зависимостей от NestJS, Prisma и почтовых библиотек):

- **`CalendarEventIterator<T extends IChronologicalItem>`** (`IIterator<T>`, паттерн **Iterator**) упорядочивает смены и дедлайны по `startAt` (с детерминированными tie-breaker'ами `endAt` и `id`) и проверяет границы через `assertCanAdvance`.
- **`ICalendarExportStrategy`** (паттерн **Strategy**) инкапсулирует сериализацию в RFC 5545 `.ics`:
  - `IcsFeedExportStrategy` формирует `METHOD:PUBLISH` для персональной `webcal://`-подписки, используя `CalendarEventIterator`.
  - `IcsInviteExportStrategy` формирует одиночные приглашения `METHOD:REQUEST` и отмены `METHOD:CANCEL` с полями `ORGANIZER`, `ATTENDEE` и `SEQUENCE`.
  - `CalendarExporter` — контекст, позволяющий переключать стратегию во время выполнения.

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
        +string id
        +Date startAt
        +Date endAt
    }

    class CalendarEventIterator~T~ {
        -T[] items
        -number index
        +CalendarEventIterator(items: Iterable~T~)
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
        -ICalendarExportStrategy strategy
        +CalendarExporter(strategy: ICalendarExportStrategy)
        +setStrategy(strategy: ICalendarExportStrategy) void
        +build(payload: ICalendarExportPayload) string
    }

    IIterator~T~ <|.. CalendarEventIterator~T~
    CalendarEventIterator~T~ ..> IChronologicalItem
    ICalendarExportStrategy <|.. IcsFeedExportStrategy
    ICalendarExportStrategy <|.. IcsInviteExportStrategy
    IcsFeedExportStrategy ..> CalendarEventIterator : сортирует события
    CalendarExporter o--> ICalendarExportStrategy : делегирует экспорт
```

---

## 8. Паттерн Proxy — кэширование метаданных папок облачного хранилища (`backend/src/core/patterns/proxy`)

В инкременте `003-storage-inbox` реализован паттерн **Proxy** (**Принцип V**): `StorageFolderCacheProxy` реализует общий интерфейс `IStorageFolderResolver` и оборачивает реальный резолвер папок облачного хранилища (`GoogleDriveStorageProvider` и `LocalDevStorageProvider`). Прокси кэширует `folderId` с настраиваемым TTL, дедуплицирует параллельные запросы одного ключа (защищая от дублирования папок при одновременных загрузках), не кэширует ошибки и освобождает ресурсы в `dispose()` (**Принцип IV**).

```mermaid
classDiagram
    class IStorageFolderMeta {
        <<interface>>
        +string folderId
        +string name
        +string? webViewLink
    }

    class IStorageFolderResolver {
        <<interface>>
        +resolveFolder(key: string) Promise~IStorageFolderMeta~
        +dispose() void
    }

    class StorageFolderCacheProxy {
        -IStorageFolderResolver realResolver
        -number ttlMs
        -Map~string, CacheEntry~ cache
        -Map~string, Promise~ inFlight
        +number size
        +resolveFolder(key: string) Promise~IStorageFolderMeta~
        +invalidate(key: string) void
        +invalidatePrefix(prefix: string) void
        +clear() void
        +dispose() void
    }

    class GoogleDriveStorageProvider {
        <<infrastructure>>
        +ensureProjectFolder(input) Promise~IStorageFolderMeta~
        +uploadFile(input) Promise~IUploadedFileResult~
        +deleteFile(fileId, credentials) Promise~void~
        +dispose() void
    }

    class LocalDevStorageProvider {
        <<infrastructure>>
        +ensureProjectFolder(input) Promise~IStorageFolderMeta~
        +uploadFile(input) Promise~IUploadedFileResult~
        +deleteFile(fileId, credentials) Promise~void~
        +dispose() void
    }

    IStorageFolderResolver <|.. StorageFolderCacheProxy
    StorageFolderCacheProxy o--> IStorageFolderResolver : делегирует при cache miss
    StorageFolderCacheProxy ..> IStorageFolderMeta
    GoogleDriveStorageProvider *-- StorageFolderCacheProxy : использует кэш папок
    LocalDevStorageProvider *-- StorageFolderCacheProxy : использует кэш папок
```

---

## 9. Паттерны Strategy (ИИ-анализ) и Adapter (Telegram Bot API) (`backend/src/core/patterns/strategy`, `backend/src/infrastructure/ai`, `backend/src/infrastructure/telegram`)

В инкременте `004-telegram-ai-inbox` реализованы два поведенческо-структурных паттерна (**Принцип V**), полностью изолирующих доменную логику `TelegramService` от внешних API Telegram и Gemini:

- **Strategy (`IAiMessageAnalyzer`)**:
  - Контракт `IAiMessageAnalyzer` и локальная эвристическая стратегия `FallbackHeuristicAiAnalyzer` расположены в чистом ООП-ядре (`backend/src/core/patterns/strategy/`), не зависят от NestJS, Prisma и сети, и выполняют детерминированное извлечение заголовка, краткого описания, проекта, типа задачи и дедлайна.
  - Инфраструктурная стратегия `GeminiAiProvider` (`backend/src/infrastructure/ai/`) вызывает Gemini API (`generateContent`), поддерживает настраиваемый прокси через `GEMINI_BASE_URL` (`baseUrl`), передаёт ключ строго в заголовке `x-goog-api-key`, повторяет запрос при `429`/`5xx` и при любой сетевой ошибке или невалидном JSON безопасно деградирует до `FallbackHeuristicAiAnalyzer`.
  - Выбор активной стратегии выполняется фабрикой DI-токена `AI_MESSAGE_ANALYZER` в `AiInfraModule`.
- **Adapter (`ITelegramClient`)**:
  - Интерфейс `ITelegramClient` (`backend/src/infrastructure/telegram/`) скрывает детали HTTP-транспорта Telegram Bot API.
  - `HttpTelegramClient` работает как со стандартным облачным `https://api.telegram.org`, так и с локальным Bot API Server (`TELEGRAM_API_BASE_URL`, поддержка файлов до 2 ГБ и прямое чтение абсолютного `file_path` с общего тома), поддерживает long polling (`getUpdates`), санитизирует токен бота в логах и освобождает внутренний кэш в `dispose()` (**Принцип IV**).
  - `NoopTelegramClient` используется при отсутствии `TELEGRAM_BOT_TOKEN` (локальная офлайн-разработка и автотесты): накапливает сообщения, редактирования и callback-ответы в памяти и возвращает детерминированный буфер в `downloadFile()`.
  - Выбор адаптера выполняется фабрикой DI-токена `TELEGRAM_CLIENT` в `TelegramInfraModule`, который вызывает `dispose()` в `onModuleDestroy()`.

```mermaid
classDiagram
    class IAiMessageAnalysisInput {
        <<interface>>
        +IAiSourceMessage[] messages
        +IAiProjectCandidate[] projects
        +string? projectHint
    }

    class IAiMessageAnalysisResult {
        <<interface>>
        +string title
        +string summary
        +string? suggestedProjectId
        +TaskType suggestedTaskType
        +Date? suggestedDeadline
    }

    class IAiMessageAnalyzer {
        <<interface>>
        +string providerName
        +string modelName
        +analyze(input: IAiMessageAnalysisInput) Promise~IAiMessageAnalysisResult~
    }

    class FallbackHeuristicAiAnalyzer {
        +string providerName
        +string modelName
        +analyze(input: IAiMessageAnalysisInput) Promise~IAiMessageAnalysisResult~
    }

    class GeminiAiProvider {
        <<infrastructure>>
        -FallbackHeuristicAiAnalyzer fallback
        -string apiKey
        -string baseUrl
        -number timeoutMs
        +string providerName
        +string modelName
        +analyze(input: IAiMessageAnalysisInput) Promise~IAiMessageAnalysisResult~
        -buildEndpointUrl() string
        -requestGenerateContent(prompt: string) Promise~string?~
    }

    class ITelegramClient {
        <<interface>>
        +isConfigured() boolean
        +sendMessage(input: ISendTelegramMessageInput) Promise~MessageRef~
        +editMessageText(input: IEditTelegramMessageInput) Promise~void~
        +answerCallbackQuery(callbackQueryId: string, text: string?) Promise~void~
        +downloadFile(fileId: string) Promise~IDownloadedTelegramFile~
        +getBotUsername() Promise~string?~
        +getUpdates(offset: number?, timeoutSeconds: number?, signal: AbortSignal?) Promise~ITelegramUpdate[]~
        +dispose() void
    }

    class HttpTelegramClient {
        <<infrastructure>>
        -ITelegramConfig telegramConfig
        -string apiBaseUrl
        -string? cachedUsername
        +isConfigured() boolean
        +sendMessage(input: ISendTelegramMessageInput) Promise~MessageRef~
        +editMessageText(input: IEditTelegramMessageInput) Promise~void~
        +answerCallbackQuery(callbackQueryId: string, text: string?) Promise~void~
        +downloadFile(fileId: string) Promise~IDownloadedTelegramFile~
        +getBotUsername() Promise~string?~
        +getUpdates(offset: number?, timeoutSeconds: number?, signal: AbortSignal?) Promise~ITelegramUpdate[]~
        +dispose() void
    }

    class NoopTelegramClient {
        <<infrastructure>>
        +INoopTelegramSentMessage[] sentMessages
        +INoopTelegramEditedMessage[] editedMessages
        +INoopTelegramAnsweredCallback[] answeredCallbacks
        +isConfigured() boolean
        +sendMessage(input: ISendTelegramMessageInput) Promise~MessageRef~
        +editMessageText(input: IEditTelegramMessageInput) Promise~void~
        +answerCallbackQuery(callbackQueryId: string, text: string?) Promise~void~
        +downloadFile(fileId: string) Promise~IDownloadedTelegramFile~
        +getBotUsername() Promise~string?~
        +getUpdates(offset: number?, timeoutSeconds: number?, signal: AbortSignal?) Promise~ITelegramUpdate[]~
        +clear() void
        +dispose() void
    }

    class TelegramService {
        <<modules>>
        -ITelegramClient telegramClient
        -IAiMessageAnalyzer aiAnalyzer
        +verifyWebhookSecret(secret: string?) void
        +handleUpdate(update: ITelegramUpdate) Promise~void~
    }

    IAiMessageAnalyzer <|.. FallbackHeuristicAiAnalyzer
    IAiMessageAnalyzer <|.. GeminiAiProvider
    GeminiAiProvider *-- FallbackHeuristicAiAnalyzer : fallback при сбое
    IAiMessageAnalyzer ..> IAiMessageAnalysisInput
    IAiMessageAnalyzer ..> IAiMessageAnalysisResult
    ITelegramClient <|.. HttpTelegramClient
    ITelegramClient <|.. NoopTelegramClient
    TelegramService o--> IAiMessageAnalyzer : анализирует переписку
    TelegramService o--> ITelegramClient : отправляет и скачивает файлы
```
