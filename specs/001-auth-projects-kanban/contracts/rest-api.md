# REST API Contract — инкремент 001

Базовый путь: `/api`. Формат: JSON. Аутентификация: httpOnly-cookie `access_token` и
`refresh_token`, которые выставляет сервер. Типы запросов и ответов лежат в
`shared/src/contracts/*.ts` и используются бэкендом и фронтендом.

## Формат ошибки (все эндпоинты)

```json
{ "code": "STAGE_TRANSITION_FORBIDDEN", "message": "Из этапа «Монтаж» нельзя перейти в «Сдача»", "value": { "from": "EDITING", "to": "DELIVERY", "allowed": ["PREPRODUCTION","SHOOTING","COLOR","SOUND"] } }
```

| HTTP | Исключение |
|---|---|
| 400 | ValidationException |
| 401 | UnauthorizedException (`AUTH_REQUIRED`) — нет действующей сессии |
| 403 | AccessDeniedException |
| 404 | NotFoundException |
| 409 | ConflictException |

Коды ошибок перечислены в [data-model.md §2.1](../data-model.md).

## Права

Обозначения в таблицах: **Р** — руководитель студии, **С** — сотрудник студии, **У** —
участник проекта (подключённый к нему сотрудник). Руководитель студии имеет доступ ко всем
проектам своей студии, даже если не подключён к ним (FR-007, FR-011).

- Пользователь, который не состоит в студии, на любой запрос к ней получает
  `403 STUDIO_ACCESS_DENIED`. Если студии нет — `404 STUDIO_NOT_FOUND`.
- Пользователь, который не подключён к проекту и не руководит его студией, на любой
  запрос к проекту получает `403 PROJECT_ACCESS_DENIED`. Если проекта нет — `404`.
- Действие только для руководителя, выполненное без этого права, — `403 ROLE_FORBIDDEN`.

---

## Auth

| Метод | Путь | Тело | Ответ | Ошибки |
|---|---|---|---|---|
| POST | `/auth/register` | `{ name, email, password }` | `201 { user }` + cookies | 400 `AUTH_EMAIL_TAKEN`, `AUTH_WEAK_PASSWORD`, `VALIDATION`* |
| POST | `/auth/login` | `{ email, password }` | `200 { user }` + cookies | 403 `AUTH_INVALID_CREDENTIALS` |
| POST | `/auth/refresh` | — | `200` + новые cookies | 401 |
| POST | `/auth/logout` | — | `204`, сессия отозвана | — |
| GET | `/auth/me` | — | `200 { user }` | 401 |

\* Ошибки проверки формата полей возвращаются общим кодом `VALIDATION`, а в `value`
передаётся список полей с ошибками.

`user = { id, name, email, createdAt }`. Поле `passwordHash` не возвращается никогда.

## Studios

| Метод | Путь | Права | Тело | Ответ / ошибки |
|---|---|---|---|---|
| GET | `/studios` | любой вошедший | — | `200 StudioSummary[]` — только студии, где пользователь состоит (FR-007). Пустой массив — показать экран «Создать студию» |
| POST | `/studios` | любой вошедший | `{ name }` | `201 Studio`, создатель становится руководителем (FR-006) |
| GET | `/studios/:studioId` | Р С | — | `200 Studio` |
| PATCH | `/studios/:studioId` | Р | `{ name }` | `200 Studio` |

`Studio = { id, name, myRole, createdAt }`, `myRole` — `HEAD` или `MEMBER`.
`StudioSummary = Studio & { membersCount, projectsCount }`, `projectsCount` — сколько
проектов видит пользователь.

## Studio members

| Метод | Путь | Права | Тело | Ответ / ошибки |
|---|---|---|---|---|
| GET | `/studios/:studioId/members` | Р С | — | `200 StudioMember[]` (`{ user, role, joinedAt }`) в порядке добавления |
| POST | `/studios/:studioId/members` | Р | `{ email, role? }`, `role` по умолчанию `MEMBER` | `201 StudioMember` · 404 `USER_NOT_FOUND` · 400 `MEMBER_ALREADY_EXISTS` |
| PATCH | `/studios/:studioId/members/:userId` | Р | `{ role }` | `200 StudioMember` · 400 `LAST_HEAD` · 404 `MEMBER_NOT_FOUND` |
| DELETE | `/studios/:studioId/members/:userId` | Р | — | `204` · 400 `LAST_HEAD` · 404 `MEMBER_NOT_FOUND`. Человек отключается от всех проектов студии, его задачи в них остаются без исполнителя |

`user = { id, name, email }`.

## Projects

| Метод | Путь | Права | Тело | Ответ / ошибки |
|---|---|---|---|---|
| GET | `/studios/:studioId/projects` | Р С | — | `200 ProjectSummary[]`: руководителю — все проекты студии, сотруднику — только те, к которым он подключён (FR-007) |
| POST | `/studios/:studioId/projects` | Р | `{ title, description?, dueDate? }` | `201 ProjectDetails`, создатель подключается к проекту (FR-009) |
| GET | `/projects/:id` | Р У | — | `200 ProjectDetails` |
| PATCH | `/projects/:id` | Р | `{ title?, description?, dueDate? }` | `200 ProjectDetails` |

`ProjectDetails = Project & { studioId, myRole }`, где `myRole` — роль пользователя в
студии проекта (`HEAD` или `MEMBER`): по ней фронтенд показывает или скрывает
элементы управления. `ProjectSummary = ProjectDetails & { membersCount }`.

## Project members

| Метод | Путь | Права | Тело | Ответ / ошибки |
|---|---|---|---|---|
| GET | `/projects/:id/members` | Р У | — | `200 ProjectMember[]` (`{ user, joinedAt }`) |
| POST | `/projects/:id/members` | Р | `{ userId }` | `201 ProjectMember` · 400 `NOT_STUDIO_MEMBER`, `MEMBER_ALREADY_EXISTS` |
| DELETE | `/projects/:id/members/:userId` | Р | — | `204` · 404 `MEMBER_NOT_FOUND`. Задачи, где этот пользователь был исполнителем, остаются без исполнителя |

Ролей в проекте нет, поэтому смены роли участника проекта тоже нет.

## Board & Tasks

### GET `/projects/:id/board` — права Р У

```json
{
  "columns": [
    { "stage": "PREPRODUCTION", "tasks": [Task, ...] },
    "... всего 6 колонок в фиксированном порядке"
  ],
  "overdue": ["taskId", "..."],
  "history": { "canUndo": false, "canRedo": false }
}
```

Задачи внутри колонки отсортированы по `rank`. Список `overdue` строит `DeadlineIterator`,
от самой просроченной задачи к наименее просроченной.

`Task = { id, title, description, type, stage, rank, priority, assignee: {id,name}|null, deadline, isOverdue, authorId, version, createdAt, updatedAt }`

### Задачи

| Метод | Путь | Права | Тело | Ответ / ошибки |
|---|---|---|---|---|
| POST | `/projects/:id/tasks` | Р | `{ title, type, stage?, priority?, description?, assigneeId?, deadline?, beforeId?, afterId? }` | `201 { task, warnings[] }`. `warnings` содержит `DEADLINE_AFTER_PROJECT_DUE`, если дедлайн позже даты сдачи проекта · 400 `TASK_VALIDATION`, `ASSIGNEE_NOT_MEMBER` |
| PATCH | `/projects/:id/tasks/:taskId` | Р | `{ expectedVersion, title?, description?, type?, priority?, assigneeId?, deadline? }` | `200 { task, warnings[] }` · 409 `TASK_VERSION_CONFLICT`. Этап здесь **не** меняется, только через `/move` |
| DELETE | `/projects/:id/tasks/:taskId` | Р | — | `204` |
| POST | `/projects/:id/tasks/:taskId/move` | Р У | `{ expectedVersion, toStage, beforeId?, afterId? }` | `200 { task, history: {canUndo, canRedo} }` · 400 `STAGE_TRANSITION_FORBIDDEN` · 409 `TASK_VERSION_CONFLICT` |

Как задаётся позиция при перемещении:
- `beforeId` / `afterId` — соседние карточки в целевой колонке; сервер вычисляет `rank`
  между ними;
- если оба поля не указаны — карточка ставится в конец колонки.

Каждое успешное перемещение записывается как `MoveTaskCommand` в историю
пользователя для этого проекта.

### Отмена и повтор

| Метод | Путь | Права | Ответ / ошибки |
|---|---|---|---|
| POST | `/projects/:id/board/undo` | Р У | `200 { task, history }` · 400 `NOTHING_TO_UNDO` · 409 `TASK_VERSION_CONFLICT`, если задачу с тех пор изменил другой участник · 404 `TASK_NOT_FOUND`, если задачу удалили |
| POST | `/projects/:id/board/redo` | Р У | аналогично, код пустой истории — `NOTHING_TO_REDO` |

Если отмена отклонена из-за конфликта или удаления задачи, эта команда убирается из
истории, чтобы при следующей отмене пользователь не получил ту же ошибку.

Участник проекта без прав руководителя на создание, изменение и удаление задач получает
`403 ROLE_FORBIDDEN` (FR-011, SC-004). Перемещать задачи и пользоваться отменой и
повтором он может.
