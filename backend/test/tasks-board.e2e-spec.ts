import { INestApplication } from '@nestjs/common';
import request from 'supertest';

import {
  BoardDto,
  CreateTaskDto,
  Priority,
  ProjectAction,
  Stage,
  STAGE_ORDER,
  StudioRole,
  TaskDto,
  TaskType,
} from '@hlopushka/shared';

import {
  addToStudio,
  connect,
  createProject,
  createStudio,
  createTestApp,
  resetDatabase,
  signUp,
  TestUser,
} from './helpers/test-app';

const PROJECT_DUE = '2030-06-30';
const TASK_BODY = { title: 'Снять интервью', type: TaskType.SHOOTING };

describe('Задачи и доска проекта (US3, FR-011–FR-015)', () => {
  let app: INestApplication;
  let head: TestUser;
  let studioId: string;
  let projectId: string;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await resetDatabase(app);
    head = await signUp(app, 'Anya');
    studioId = await createStudio(head);
    projectId = await createProject(head, studioId, { title: 'Клип', dueDate: PROJECT_DUE });
  });

  const projectUrl = (id = projectId): string => `/api/projects/${id}`;
  const boardUrl = (id = projectId): string => `${projectUrl(id)}/board`;
  const tasksUrl = (id = projectId): string => `${projectUrl(id)}/tasks`;
  const taskUrl = (taskId: string, id = projectId): string => `${tasksUrl(id)}/${taskId}`;

  async function createTask(
    overrides: Partial<CreateTaskDto> = {},
    id = projectId,
  ): Promise<TaskDto> {
    const response = await head.agent
      .post(tasksUrl(id))
      .send({ ...TASK_BODY, ...overrides })
      .expect(201);
    return response.body.task as TaskDto;
  }

  async function readBoard(): Promise<BoardDto> {
    return (await head.agent.get(boardUrl()).expect(200)).body as BoardDto;
  }

  it('участник переносит карточку между соседями и переставляет её в той же колонке', async () => {
    const member = await signUp(app, 'Mover');
    await addToStudio(head, studioId, member);
    await connect(head, projectId, member);
    const first = await createTask({ stage: Stage.IN_PROGRESS });
    const last = await createTask({ stage: Stage.IN_PROGRESS });
    const task = await createTask();
    const url = `${taskUrl(task.id)}/move`;

    const moved = await member.agent
      .post(url)
      .send({
        expectedVersion: 0,
        toStage: Stage.IN_PROGRESS,
        afterId: first.id,
        beforeId: last.id,
      })
      .expect(200);
    expect(moved.body).toMatchObject({
      task: { id: task.id, stage: Stage.IN_PROGRESS, version: 1 },
      history: { canUndo: true, canRedo: false },
    });
    const inProgressTasks = async () =>
      (await readBoard()).columns
        .find(({ stage }) => stage === Stage.IN_PROGRESS)
        ?.tasks.map(({ id }) => id);
    expect(await inProgressTasks()).toEqual([first.id, task.id, last.id]);

    await member.agent.post(url).send({ expectedVersion: 1, toStage: Stage.IN_PROGRESS }).expect(200);
    expect(await inProgressTasks()).toEqual([first.id, last.id, task.id]);
  });

  it('повторяет перенос с актуальной версией и заново проверяет исходный этап', async () => {
    const task = await createTask({ stage: Stage.IN_PROGRESS });
    const url = `${taskUrl(task.id)}/move`;
    const move = (expectedVersion: number, toStage: Stage) =>
      head.agent.post(url).send({ expectedVersion, toStage });

    await move(0, Stage.TODO).expect(200);
    const denied = await move(0, Stage.DONE).expect(400);
    expect(denied.body).toMatchObject({
      code: 'STAGE_TRANSITION_FORBIDDEN',
      value: {
        from: Stage.TODO,
        to: Stage.DONE,
      },
    });

    const retried = await move(0, Stage.IN_PROGRESS).expect(200);
    expect(retried.body.task).toMatchObject({ stage: Stage.IN_PROGRESS, version: 2 });
  });

  it('отказывает сотруднику без доступа к проекту и защищает карточки соседнего проекта', async () => {
    const outsider = await signUp(app, 'Outsider');
    await addToStudio(head, studioId, outsider);
    const otherProject = await createProject(head, studioId, { title: 'Другой проект' });
    const task = await createTask();
    const otherTask = await createTask({ stage: Stage.IN_PROGRESS }, otherProject);
    const move = { expectedVersion: 0, toStage: Stage.IN_PROGRESS };

    const denied = await outsider.agent
      .post(`${taskUrl(task.id)}/move`)
      .send(move)
      .expect(403);
    expect(denied.body.code).toBe('PROJECT_ACCESS_DENIED');
    const missing = await head.agent
      .post(`${taskUrl(otherTask.id)}/move`)
      .send(move)
      .expect(404);
    expect(missing.body.code).toBe('TASK_NOT_FOUND');
    const neighbor = await head.agent
      .post(`${taskUrl(task.id)}/move`)
      .send({ ...move, beforeId: otherTask.id })
      .expect(400);
    expect(neighbor.body.code).toBe('TASK_VALIDATION');
  });

  it('сохраняет разные ранги при одновременных переносах в одну позицию', async () => {
    const first = await createTask({ stage: Stage.IN_PROGRESS });
    const last = await createTask({ stage: Stage.IN_PROGRESS });
    const tasks = await Promise.all([createTask(), createTask()]);
    const moved = await Promise.all(
      tasks.map((task) =>
        head.agent
          .post(`${taskUrl(task.id)}/move`)
          .send({
            expectedVersion: 0,
            toStage: Stage.IN_PROGRESS,
            afterId: first.id,
            beforeId: last.id,
          })
          .expect(200),
      ),
    );

    const ranks = moved.map(({ body }) => (body.task as TaskDto).rank);
    expect(new Set(ranks).size).toBe(2);
    expect(ranks.every((rank) => first.rank < rank && rank < last.rank)).toBe(true);
  });

  it('пустая доска отдаёт все четыре этапа и пустую историю', async () => {
    expect(await readBoard()).toEqual({
      columns: STAGE_ORDER.map((stage) => ({ stage, tasks: [] })),
      overdue: [],
      history: { canUndo: false, canRedo: false },
    });
  });

  it('создание, редактирование с очисткой полей и удаление отражаются на доске', async () => {
    const assignee = await signUp(app, 'Borya');
    await addToStudio(head, studioId, assignee);
    await connect(head, projectId, assignee);

    const deadline = '2030-06-30T18:00:00.000Z';
    const created = await head.agent
      .post(tasksUrl())
      .send({
        ...TASK_BODY,
        title: '  Снять интервью  ',
        description: 'Черновик',
        assigneeId: assignee.id,
        deadline,
      })
      .expect(201);
    const task = created.body.task as TaskDto;
    expect(created.body).toEqual({ task, warnings: [] });
    expect(task).toMatchObject({
      ...TASK_BODY,
      description: 'Черновик',
      stage: Stage.TODO,
      priority: Priority.MEDIUM,
      rank: expect.any(String),
      assignee: { id: assignee.id, name: assignee.name },
      authorId: head.id,
      deadline,
      version: 0,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });

    const changed = await head.agent
      .patch(taskUrl(task.id))
      .send({ expectedVersion: task.version, type: TaskType.EDITING, priority: Priority.HIGH })
      .expect(200);
    expect(changed.body.task).toMatchObject({
      stage: task.stage,
      rank: task.rank,
      assignee: task.assignee,
      deadline,
      description: 'Черновик',
      type: TaskType.EDITING,
      priority: Priority.HIGH,
      version: 1,
    });

    const cleared = await head.agent
      .patch(taskUrl(task.id))
      .send({ expectedVersion: 1, description: null, assigneeId: null, deadline: null })
      .expect(200);
    expect(cleared.body).toMatchObject({
      task: { description: null, assignee: null, deadline: null, isOverdue: false, version: 2 },
      warnings: [],
    });
    expect((await readBoard()).columns[0]?.tasks).toEqual([cleared.body.task]);

    await head.agent.delete(taskUrl(task.id)).expect(204);
    expect((await readBoard()).columns[0]?.tasks).toEqual([]);
    expect((await head.agent.delete(taskUrl(task.id)).expect(404)).body.code).toBe(
      'TASK_NOT_FOUND',
    );
  });

  it('порядок карточек сохраняется, а просроченные задачи сортируются по дедлайну', async () => {
    const first = await createTask({
      type: TaskType.EDITING,
      deadline: '2002-01-01T12:00:00.000Z',
    });
    const last = await createTask({ type: TaskType.EDITING, deadline: '2099-01-01T12:00:00.000Z' });
    const middle = await createTask({
      type: TaskType.EDITING,
      afterId: first.id,
      beforeId: last.id,
      deadline: '2001-01-01T12:00:00.000Z',
    });
    const withoutDeadline = await createTask({ type: TaskType.EDITING });
    const delivered = await createTask({
      type: TaskType.EDITING,
      stage: Stage.DONE,
      deadline: '2000-01-01T12:00:00.000Z',
    });
    const board = await readBoard();

    expect(
      board.columns
        .find((column) => column.stage === Stage.TODO)
        ?.tasks.map(({ id, isOverdue }) => ({ id, isOverdue })),
    ).toEqual([
      { id: first.id, isOverdue: true },
      { id: middle.id, isOverdue: true },
      { id: last.id, isOverdue: false },
      { id: withoutDeadline.id, isOverdue: false },
    ]);
    expect(board.columns.find((column) => column.stage === Stage.DONE)?.tasks).toEqual([
      expect.objectContaining({ id: delivered.id, isOverdue: false }),
    ]);
    expect(board.overdue).toEqual([middle.id, first.id]);
  });

  it('дедлайн после даты сдачи сохраняется с предупреждением при создании и изменении', async () => {
    const deadline = '2030-07-01T00:00:00.000Z';
    const created = await head.agent
      .post(tasksUrl())
      .send({ ...TASK_BODY, deadline })
      .expect(201);
    expect(created.body.task.deadline).toBe(deadline);
    expect(created.body.warnings).toContain('DEADLINE_AFTER_PROJECT_DUE');

    const other = await createTask();
    const updated = await head.agent
      .patch(taskUrl(other.id))
      .send({ expectedVersion: other.version, deadline })
      .expect(200);
    expect(updated.body.task.deadline).toBe(deadline);
    expect(updated.body.warnings).toContain('DEADLINE_AFTER_PROJECT_DUE');
  });

  it('параллельное создание сохраняет все задачи с разными позициями в одной колонке', async () => {
    const tasks = await Promise.all(
      ['Интервью', 'Врезки', 'Титры', 'Плашки'].map((title) => createTask({ title })),
    );
    const columnTasks = (await readBoard()).columns[0]?.tasks;

    expect(columnTasks).toHaveLength(tasks.length);
    expect(columnTasks).toEqual(expect.arrayContaining(tasks));
    expect(new Set(columnTasks?.map(({ rank }) => rank)).size).toBe(tasks.length);
  });

  it('руководитель студии без подключения управляет задачами, подключённый сотрудник только читает доску', async () => {
    const secondHead = await signUp(app, 'Vika');
    const member = await signUp(app, 'Borya');
    await addToStudio(head, studioId, secondHead, StudioRole.HEAD);
    await addToStudio(head, studioId, member);
    await connect(head, projectId, member);

    await secondHead.agent.get(boardUrl()).expect(200);
    const created = await secondHead.agent.post(tasksUrl()).send(TASK_BODY).expect(201);
    const task = created.body.task as TaskDto;
    expect(task.authorId).toBe(secondHead.id);
    expect((await member.agent.get(boardUrl()).expect(200)).body.columns[0]?.tasks).toEqual([task]);

    const denied = await Promise.all([
      member.agent.post(tasksUrl()).send(TASK_BODY).expect(403),
      member.agent
        .patch(taskUrl(task.id))
        .send({ expectedVersion: task.version, title: 'Новое название' })
        .expect(403),
      member.agent.delete(taskUrl(task.id)).expect(403),
    ]);
    for (const response of denied) {
      expect(response.body).toMatchObject({
        code: 'ROLE_FORBIDDEN',
        value: { role: StudioRole.MEMBER, action: ProjectAction.MANAGE_TASKS },
      });
    }
    expect((await readBoard()).columns[0]?.tasks).toEqual([task]);
  });

  it('доска требует сессию и доступ к проекту', async () => {
    const outsider = await signUp(app, 'Vika');
    const disconnected = await signUp(app, 'Borya');
    await addToStudio(head, studioId, disconnected);

    expect((await request(app.getHttpServer()).get(boardUrl()).expect(401)).body.code).toBe(
      'AUTH_REQUIRED',
    );
    expect((await outsider.agent.get(boardUrl()).expect(403)).body.code).toBe(
      'PROJECT_ACCESS_DENIED',
    );
    expect((await disconnected.agent.get(boardUrl()).expect(403)).body.code).toBe(
      'PROJECT_ACCESS_DENIED',
    );
  });

  it('участника другого проекта нельзя назначить, а задачи и позиции ограничены своим проектом', async () => {
    const anotherProject = await createProject(head, studioId, { title: 'Реклама' });
    const anotherTask = await createTask({}, anotherProject);
    const task = await createTask();
    const assignee = await signUp(app, 'Borya');
    await addToStudio(head, studioId, assignee);
    await connect(head, anotherProject, assignee);

    const badCreate = await head.agent
      .post(tasksUrl())
      .send({ ...TASK_BODY, assigneeId: assignee.id })
      .expect(400);
    expect(badCreate.body.code).toBe('ASSIGNEE_NOT_MEMBER');
    const badUpdate = await head.agent
      .patch(taskUrl(task.id))
      .send({ expectedVersion: task.version, assigneeId: assignee.id })
      .expect(400);
    expect(badUpdate.body.code).toBe('ASSIGNEE_NOT_MEMBER');

    const crossProjectUpdate = await head.agent
      .patch(taskUrl(anotherTask.id))
      .send({ expectedVersion: anotherTask.version, title: 'Чужая задача' })
      .expect(404);
    expect(crossProjectUpdate.body.code).toBe('TASK_NOT_FOUND');
    expect((await head.agent.delete(taskUrl(anotherTask.id)).expect(404)).body.code).toBe(
      'TASK_NOT_FOUND',
    );
    expect(
      (
        await head.agent
          .post(tasksUrl())
          .send({ ...TASK_BODY, beforeId: anotherTask.id })
          .expect(400)
      ).body.code,
    ).toBe('TASK_VALIDATION');

    expect((await readBoard()).columns[0]?.tasks).toEqual([task]);
    expect(
      (await head.agent.get(boardUrl(anotherProject)).expect(200)).body.columns[0]?.tasks,
    ).toEqual([anotherTask]);
  });

  it('при двух изменениях одной версии сохраняется только одно', async () => {
    const task = await createTask();
    const updates = await Promise.all(
      ['Первое изменение', 'Второе изменение'].map((title) =>
        head.agent.patch(taskUrl(task.id)).send({ expectedVersion: task.version, title }),
      ),
    );

    expect(updates.map(({ status }) => status).sort()).toEqual([200, 409]);
    const saved = updates.find(({ status }) => status === 200)?.body.task as TaskDto;
    expect(saved.version).toBe(task.version + 1);
    expect(updates.find(({ status }) => status === 409)?.body.code).toBe('TASK_VERSION_CONFLICT');
    expect((await readBoard()).columns[0]?.tasks).toEqual([saved]);
  });

  it('отклоняет недопустимые поля и не меняет задачу', async () => {
    const task = await createTask();
    for (const body of [
      { title: 'Изменение без версии' },
      { expectedVersion: -1, title: 'Отрицательная версия' },
      { expectedVersion: task.version, stage: Stage.IN_PROGRESS },
      { expectedVersion: task.version, title: null },
    ]) {
      expect((await head.agent.patch(taskUrl(task.id)).send(body).expect(400)).body.code).toBe(
        'TASK_VALIDATION',
      );
    }
    for (const body of [
      { ...TASK_BODY, title: '  ' },
      { ...TASK_BODY, deadline: '2030-02-30T12:00:00.000Z' },
    ]) {
      expect((await head.agent.post(tasksUrl()).send(body).expect(400)).body.code).toBe(
        'TASK_VALIDATION',
      );
    }
    expect((await readBoard()).columns[0]?.tasks).toEqual([task]);
  });

  it('отменяет и повторяет цепочку из трёх перемещений, сохраняя историю отдельно по пользователям', async () => {
    const member = await signUp(app, 'UndoMember');
    await addToStudio(head, studioId, member);
    await connect(head, projectId, member);
    const task = await createTask({ stage: Stage.TODO });
    const initialRank = task.rank;
    const moveUrl = `${taskUrl(task.id)}/move`;

    const m1 = await member.agent
      .post(moveUrl)
      .send({ expectedVersion: 0, toStage: Stage.IN_PROGRESS })
      .expect(200);
    expect(m1.body.history).toEqual({ canUndo: true, canRedo: false });

    const m2 = await member.agent
      .post(moveUrl)
      .send({ expectedVersion: 1, toStage: Stage.REVISIONS })
      .expect(200);
    const m3 = await member.agent
      .post(moveUrl)
      .send({ expectedVersion: 2, toStage: Stage.DONE })
      .expect(200);
    const finalRank = (m3.body.task as TaskDto).rank;

    // У другого пользователя история пуста, а у выполнившего перенос — активна.
    expect((await head.agent.get(boardUrl()).expect(200)).body.history).toEqual({
      canUndo: false,
      canRedo: false,
    });
    expect((await head.agent.post(`${boardUrl()}/undo`).expect(400)).body.code).toBe(
      'NOTHING_TO_UNDO',
    );
    expect((await member.agent.get(boardUrl()).expect(200)).body.history).toEqual({
      canUndo: true,
      canRedo: false,
    });

    const u1 = await member.agent.post(`${boardUrl()}/undo`).expect(200);
    expect(u1.body).toMatchObject({
      task: { id: task.id, stage: Stage.REVISIONS, rank: (m2.body.task as TaskDto).rank },
      history: { canUndo: true, canRedo: true },
    });
    const u2 = await member.agent.post(`${boardUrl()}/undo`).expect(200);
    expect(u2.body).toMatchObject({
      task: { id: task.id, stage: Stage.IN_PROGRESS, rank: (m1.body.task as TaskDto).rank },
      history: { canUndo: true, canRedo: true },
    });
    const u3 = await member.agent.post(`${boardUrl()}/undo`).expect(200);
    expect(u3.body).toMatchObject({
      task: { id: task.id, stage: Stage.TODO, rank: initialRank },
      history: { canUndo: false, canRedo: true },
    });
    expect((await member.agent.post(`${boardUrl()}/undo`).expect(400)).body.code).toBe(
      'NOTHING_TO_UNDO',
    );

    await member.agent.post(`${boardUrl()}/redo`).expect(200);
    await member.agent.post(`${boardUrl()}/redo`).expect(200);
    const r3 = await member.agent.post(`${boardUrl()}/redo`).expect(200);
    expect(r3.body).toMatchObject({
      task: { id: task.id, stage: Stage.DONE, rank: finalRank },
      history: { canUndo: true, canRedo: false },
    });
    expect((await member.agent.post(`${boardUrl()}/redo`).expect(400)).body.code).toBe(
      'NOTHING_TO_REDO',
    );
  });

  it('отклоняет отмену при чужом изменении или удалении задачи и удаляет сломанную команду из истории', async () => {
    const member = await signUp(app, 'ConflictMember');
    await addToStudio(head, studioId, member);
    await connect(head, projectId, member);
    const first = await createTask({ title: 'Первая' });
    const second = await createTask({ title: 'Вторая' });
    const third = await createTask({ title: 'Третья' });

    await member.agent
      .post(`${taskUrl(first.id)}/move`)
      .send({ expectedVersion: 0, toStage: Stage.IN_PROGRESS })
      .expect(200);
    await member.agent
      .post(`${taskUrl(second.id)}/move`)
      .send({ expectedVersion: 0, toStage: Stage.IN_PROGRESS })
      .expect(200);
    await member.agent
      .post(`${taskUrl(third.id)}/move`)
      .send({ expectedVersion: 0, toStage: Stage.IN_PROGRESS })
      .expect(200);

    // Руководитель удаляет третью задачу и редактирует вторую.
    await head.agent.delete(taskUrl(third.id)).expect(204);
    await head.agent
      .patch(taskUrl(second.id))
      .send({ expectedVersion: 1, title: 'Изменена руководителем' })
      .expect(200);

    // Отмена третьей → 404 TASK_NOT_FOUND, команда удалена из истории.
    expect((await member.agent.post(`${boardUrl()}/undo`).expect(404)).body.code).toBe(
      'TASK_NOT_FOUND',
    );
    // Отмена второй → 409 TASK_VERSION_CONFLICT, команда удалена из истории.
    expect((await member.agent.post(`${boardUrl()}/undo`).expect(409)).body.code).toBe(
      'TASK_VERSION_CONFLICT',
    );
    // Следующая отмена сразу возвращает первую задачу в исходный этап.
    const reverted = await member.agent.post(`${boardUrl()}/undo`).expect(200);
    expect(reverted.body).toMatchObject({
      task: { id: first.id, stage: Stage.TODO },
      history: { canUndo: false, canRedo: true },
    });
  });

  it('отказывает постороннему и неподключённому сотруднику в undo и redo', async () => {
    const disconnected = await signUp(app, 'NoBoardAccess');
    await addToStudio(head, studioId, disconnected);

    expect((await disconnected.agent.post(`${boardUrl()}/undo`).expect(403)).body.code).toBe(
      'PROJECT_ACCESS_DENIED',
    );
    expect((await disconnected.agent.post(`${boardUrl()}/redo`).expect(403)).body.code).toBe(
      'PROJECT_ACCESS_DENIED',
    );
  });
});
