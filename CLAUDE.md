# CLAUDE.md

Правила работы в репозитории «Хлопушки» для Claude Code.

## Ветки

Над проектом работают двое, у каждой части своя рабочая ветка от `develop`:

| Ветка | Что в ней меняют |
|---|---|
| `backend` | `backend/src`, `backend/test` |
| `base` | база: `backend/prisma` (schema.prisma, миграции, seed), `docker-compose.yml` |
| `frontend` | `frontend/` |

```text
backend ─┐
base ────┼─ PR ─→ develop ─ PR ─→ main
frontend ┘
```

- **Коммиты делаются только в рабочих ветках.** Напрямую в `develop` и `main` не
  коммитить и не пушить.
- **`develop` — общая ветка для интеграции и тестов.** Изменения попадают в неё через
  pull request из рабочей ветки. PR маленький: один этап или одна задача из
  `specs/<фича>/tasks.md`, со ссылкой на issue (`Closes #N`).
- `Closes #N` закрывает задачу только при слиянии в `main` (ветку по умолчанию). Поэтому
  сразу после слияния PR в `develop` задачу закрывают вручную со ссылкой на PR:
  `gh issue close N --comment "Сделано в #PR, влито в develop."`.
- **`main` — чистая ветка.** Изменения попадают в `main` только из `develop`, после
  тестирования, через pull request `develop → main`.
- Перед началом работы и перед каждым PR подтягивать `develop` в свою ветку:
  `git merge origin/develop`. Конфликты решать в рабочей ветке, а не в `develop`.
- Контракты в `shared/` нужны и фронтенду, и бэкенду. Их меняют отдельным маленьким PR в
  `develop` из той ветки, которой они понадобились первыми, и сразу подтягивают в
  остальные ветки.
- Миграции базы вливаются в `develop` раньше кода, который на них опирается.
- Перед PR в `develop` должны пройти тесты, линтеры и сборка той части, которая менялась.
- Перед PR в `main` должны пройти:
  - юнит-тесты (`npm run test:core -w backend`, `npm run test:unit -w backend`);
  - e2e-тесты бэкенда на отдельной базе `hlopushka_test` (`npm run test:e2e -w backend`,
    нужен запущенный Postgres);
  - линтеры (`npm run lint`, `npm run lint -w frontend`);
  - сборка (`npm run build`);
  - ручная проверка сценариев из `specs/<фича>/quickstart.md`.
- Историю `main` и `develop` не переписывать. Force push и удаление этих веток запрещены
  правилами на GitHub.
- Не переключать ветки, пока запущены dev-серверы: watch-режим упадёт на пропавших файлах.

## Коммиты

- Сообщение — короткая фраза на английском в повелительном наклонении, например
  `Add project members management`. Без префиксов `docs:`/`feat:`, номеров фич, ссылок на
  `/speckit-*` и перечислений через `;`. Подробности — пунктами в теле коммита.
- Без строк `Co-Authored-By` и любой другой атрибуции Claude — ни в коммитах, ни в PR.
- Автор коммитов — noreply-адрес GitHub своего аккаунта (`<id>+<логин>@users.noreply.github.com`),
  заданный в локальном `git config` репозитория. Личную почту в историю не допускать.

## Публичные тексты

- Репозиторий публичный. README — описание продукта: без упоминаний учёбы, статуса и
  «следующих шагов», без инструкций по локальному запуску (до выкладки на сервер).
- Не коммитить `.env`, ключи и любые реальные секреты.

## Процесс

- Фичи ведутся по Spec Kit: `specs/NNN-название/` → spec, plan, tasks, implement.
- Задачи и исполнители — в GitHub Issues и на доске GitHub Projects репозитория, а не в
  README. Метки частей: `backend`, `base`, `frontend`.
- Правила кода и структуры — в [`.specify/memory/constitution.md`](.specify/memory/constitution.md);
  они обязательны.
- Документация, комментарии в ядре и общение — на русском.

## Локальный запуск (для разработки)

```bash
colima start                       # движок Docker на macOS
docker compose up -d postgres
npm run build:shared
npm run dev -w backend             # http://localhost:4000/api
npm run dev -w frontend            # http://localhost:3000
```

Демо-пользователи: `npm run seed -w backend` (данные в `backend/prisma/seed.ts`).
