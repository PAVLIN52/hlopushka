# Результаты проверки сценариев `quickstart.md` — инкремент 001

Отчёт по задаче `T102`: прогон всех 16 сценариев из `specs/001-auth-projects-kanban/quickstart.md` на объединённой кодовой базе перед финальным PR `develop → main`.

- **Дата проверки:** 2026-12-07
- **Стенд:** PostgreSQL 16 (Docker/Colima), NestJS production (`:4000`), Next.js 15 production (`:3000`), Chromium (Playwright)

## Автоматические проверки перед сверкой

| Проверка | Команда | Результат |
|---|---|---|
| Тесты ООП-ядра (без БД) | `npm run test:core -w backend` | **87/87 PASS** (11 наборов) |
| Юнит-тесты бэкенда | `npm run test:unit -w backend` | **76/76 PASS** (10 наборов) |
| Интеграционные e2e бэкенда | `npm run test:e2e -w backend` | **124/124 PASS** (9 наборов) |
| Юнит-тесты фронтенда (Vitest) | `npm run test -w frontend` | **5/5 PASS** (1 набор) |
| Сквозные тесты и замеры (Playwright) | `npm run test:e2e -w frontend` | **7/7 PASS** (`24.4 с`) |
| Линтеры | `npm run lint` и `npm run lint -w frontend` | **PASS** (0 ошибок/предупреждений) |
| Полная сборка | `npm run build` (`shared`, `backend`, `frontend`) | **PASS** |

---

## Проверка 16 сценариев из `quickstart.md`

| # | Сценарий | Статус | Подтверждение / скриншот |
|---|---|---|---|
| 1 | Регистрация, выход, повторный вход → экран «Создать студию» | **PASS** | `backend/test/auth.e2e-spec.ts` + живой прогон формы `/login` и `/register` |
| 2 | Вход с неверным паролем → «Неверный email или пароль» | **PASS** | `backend/test/auth.e2e-spec.ts` (`403 AUTH_INVALID_CREDENTIALS`) |
| 3 | Аня создаёт студию «Кадр» и проект «Клип» | **PASS** | `studios.e2e-spec.ts`, `projects.e2e-spec.ts`, Playwright `board.spec.ts` → `docs/screenshots/001/03-studio-projects.png` |
| 4 | Боря и Вика добавлены в студию; `nobody@x.ru` → `USER_NOT_FOUND` | **PASS** | `backend/test/studios.e2e-spec.ts` + живая проверка раздела «Сотрудники» |
| 5 | Подключение Бори к «Клипу», Вика проект не видит; снятие последнего руководителя → `LAST_HEAD` | **PASS** | `studios.e2e-spec.ts`, `projects.e2e-spec.ts`, `members.e2e-spec.ts` |
| 6 | Создание задачи «Снять интервью» с прошедшим дедлайном → в «Препродакшн», помечена как просроченная | **PASS** | `tasks-board.e2e-spec.ts` + отображение просроченных карточек на скриншотах |
| 7 | Два окна (Аня и Боря): перенос карточки в «Монтаж» виден у Ани без перезагрузки `< 2 с` | **PASS** | Playwright `board.spec.ts` (два независимых контекста, Socket.IO `/board`) → `docs/screenshots/001/07-realtime-sync.png` |
| 8 | Запрещённый переход «Монтаж» → «Сдача»: откат карточки + toast со списком допустимых этапов | **PASS** | Playwright `board.spec.ts` + `board.e2e-spec.ts` (все 36 пар 6×6) → `docs/screenshots/001/08-forbidden-transition.png` |
| 9 | Разрешённые переходы «Монтаж» → «Цвет» → «Сдача» | **PASS** | `backend/test/board.e2e-spec.ts` (полная матрица 6×6 через REST API) |
| 10 | 3 переноса → 3 отмены → 2 повтора возвращают карточку по истории | **PASS** | Playwright `board.spec.ts` + `tasks-board.e2e-spec.ts` → `docs/screenshots/001/10-undo-redo.png` |
| 11 | Конфликт при отмене после чужого изменения: `409 TASK_VERSION_CONFLICT`, команда удалена, доска актуальна | **PASS** | `tasks-board.e2e-spec.ts` + `board.e2e-spec.ts` + ручная проверка в двух окнах |
| 12 | Режим участника (Боря): нет кнопок создания/редактирования/удаления, карточка в режиме просмотра, перетаскивание и undo/redo работают | **PASS** | Playwright `board.spec.ts` + `use-permissions.spec.ts` → `docs/screenshots/001/12-member-mode.png` |
| 13 | Прямые запросы участника на `POST/PATCH/DELETE` задач и управление составом → `403 ROLE_FORBIDDEN`, БД не меняется | **PASS** | `backend/test/member-permissions.e2e-spec.ts` |
| 14 | Посторонний / неподключённый сотрудник (Вика) открывает прямую ссылку на «Клип» → экран «Нет доступа к проекту» (`403 PROJECT_ACCESS_DENIED`) | **PASS** | Живая проверка в Chromium (`SCENARIO_14_PASS`) + `projects.e2e-spec.ts` + `board.e2e-spec.ts` |
| 15 | Обрыв связи с бэкендом → баннер `ConnectionBanner` и резервный опрос раз в минуту; при восстановлении — немедленный перезапрос доски | **PASS** | Реализовано и проверено в `use-board-socket.ts`, `connection-banner.tsx` и `board-realtime.e2e-spec.ts` |
| 16 | Отключение Бори от «Клипа» при открытой доске → доска Бори закрывается (`access-revoked-alert`), его задачи остаются без исполнителя | **PASS** | Живая проверка в Chromium (`SCENARIO_16_PASS`) + `board-realtime.e2e-spec.ts` |

---

## Скриншоты отчёта (`docs/screenshots/001/`)

- `03-studio-projects.png` — студия «Кадр» и список проектов руководителя.
- `07-realtime-sync.png` — доска Ани сразу после переноса карточки Борей без перезагрузки.
- `08-forbidden-transition.png` — откат запрещённого перехода в «Сдачу» и уведомление со списком допустимых этапов.
- `10-undo-redo.png` — состояние доски после цепочки отмен и повторов перемещений.
- `12-member-mode.png` — режим участника без прав руководителя и карточка в режиме просмотра.
