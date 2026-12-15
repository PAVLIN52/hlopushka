import { INestApplication } from '@nestjs/common';

import { Stage, STAGE_ORDER, StudioRole, TaskDto, TaskType } from '@hlopushka/shared';

import { PrismaService } from '../src/infrastructure/prisma/prisma.service';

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

const FORBIDDEN_TRANSITIONS: Readonly<Record<Stage, ReadonlySet<Stage>>> = {
  [Stage.TODO]: new Set([Stage.DONE, Stage.REVISIONS]),
  [Stage.IN_PROGRESS]: new Set(),
  [Stage.DONE]: new Set([Stage.TODO]),
  [Stage.REVISIONS]: new Set(),
};

function isForbiddenTransition(from: Stage, to: Stage): boolean {
  return FORBIDDEN_TRANSITIONS[from].has(to);
}

function expectedAllowedTransitions(from: Stage): Stage[] {
  return STAGE_ORDER.filter((stage) => stage !== from && !isForbiddenTransition(from, stage));
}

describe('Доска, переходы 4×4, конфликты версий и доступ посторонних (T095, T096)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app?.close();
  });

  async function createTask(
    actor: TestUser,
    projectId: string,
    body: { title: string; stage: Stage; type?: TaskType },
  ): Promise<TaskDto> {
    const response = await actor.agent
      .post(`/api/projects/${projectId}/tasks`)
      .send({ type: TaskType.OTHER, ...body })
      .expect(201);
    return response.body.task as TaskDto;
  }

  describe('Полная матрица переходов 4×4 через REST API (FR-013)', () => {
    let head: TestUser;
    let studioId: string;
    let projectId: string;

    beforeAll(async () => {
      await resetDatabase(app);
      head = await signUp(app, 'MatrixHead');
      studioId = await createStudio(head, 'Матрица');
      projectId = await createProject(head, studioId, { title: 'Переходы' });
    });

    it.each(STAGE_ORDER)('проверяет все 4 перехода из этапа %s', async (from) => {
      let forbiddenCount = 0;
      let allowedCount = 0;

      for (const to of STAGE_ORDER) {
        const task = await createTask(head, projectId, { title: `${from} -> ${to}`, stage: from });
        const moveUrl = `/api/projects/${projectId}/tasks/${task.id}/move`;

        if (isForbiddenTransition(from, to)) {
          forbiddenCount += 1;
          const denied = await head.agent
            .post(moveUrl)
            .send({ expectedVersion: task.version, toStage: to })
            .expect(400);

          expect(denied.body).toMatchObject({
            code: 'STAGE_TRANSITION_FORBIDDEN',
            value: {
              from,
              to,
              allowed: expectedAllowedTransitions(from),
            },
          });
          expect(denied.body.value.allowed).toEqual(expectedAllowedTransitions(from));

          const persisted = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
          expect(persisted.stage).toBe(from);
          expect(persisted.version).toBe(task.version);
        } else {
          allowedCount += 1;
          const moved = await head.agent
            .post(moveUrl)
            .send({ expectedVersion: task.version, toStage: to })
            .expect(200);

          expect(moved.body.task).toMatchObject({
            id: task.id,
            stage: to,
            version: task.version + 1,
          });

          const persisted = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
          expect(persisted.stage).toBe(to);
          expect(persisted.version).toBe(task.version + 1);
        }
      }

      const expectedForbidden = FORBIDDEN_TRANSITIONS[from].size;
      expect(forbiddenCount).toBe(expectedForbidden);
      expect(allowedCount).toBe(STAGE_ORDER.length - expectedForbidden);
    });
  });

  describe('Конфликт версий и undo/redo после чужого изменения (FR-014, FR-015)', () => {
    let head: TestUser;
    let secondHead: TestUser;
    let member: TestUser;
    let studioId: string;
    let projectId: string;

    beforeAll(async () => {
      await resetDatabase(app);
      head = await signUp(app, 'ConflictHead');
      secondHead = await signUp(app, 'ConflictSecondHead');
      member = await signUp(app, 'ConflictMember');
      studioId = await createStudio(head, 'Конфликты');
      await addToStudio(head, studioId, secondHead, StudioRole.HEAD);
      await addToStudio(head, studioId, member, StudioRole.MEMBER);
    });

    beforeEach(async () => {
      projectId = await createProject(head, studioId, { title: 'Проект конфликтов' });
      await connect(head, projectId, member);
    });

    it('отклоняет undo с 409 TASK_VERSION_CONFLICT после чужого move и удаляет команду из истории', async () => {
      const keepTask = await createTask(head, projectId, {
        title: 'Незатронутая задача',
        stage: Stage.TODO,
      });
      const conflictTask = await createTask(head, projectId, {
        title: 'Конфликтная задача',
        stage: Stage.TODO,
      });

      await member.agent
        .post(`/api/projects/${projectId}/tasks/${keepTask.id}/move`)
        .send({ expectedVersion: 0, toStage: Stage.IN_PROGRESS })
        .expect(200);
      await member.agent
        .post(`/api/projects/${projectId}/tasks/${conflictTask.id}/move`)
        .send({ expectedVersion: 0, toStage: Stage.IN_PROGRESS })
        .expect(200);

      // Другой пользователь переносит задачу между move и undo первого пользователя.
      await head.agent
        .post(`/api/projects/${projectId}/tasks/${conflictTask.id}/move`)
        .send({ expectedVersion: 1, toStage: Stage.DONE })
        .expect(200);

      const conflictUndo = await member.agent
        .post(`/api/projects/${projectId}/board/undo`)
        .expect(409);
      expect(conflictUndo.body.code).toBe('TASK_VERSION_CONFLICT');

      const conflictPersisted = await prisma.task.findUniqueOrThrow({
        where: { id: conflictTask.id },
      });
      expect(conflictPersisted.stage).toBe(Stage.DONE);
      expect(conflictPersisted.version).toBe(2);

      // Сломанная команда удалена: следующий undo сразу откатывает предыдущий перенос.
      const nextUndo = await member.agent
        .post(`/api/projects/${projectId}/board/undo`)
        .expect(200);
      expect(nextUndo.body).toMatchObject({
        task: { id: keepTask.id, stage: Stage.TODO, version: 2 },
        history: { canUndo: false, canRedo: true },
      });

      const emptyUndo = await member.agent
        .post(`/api/projects/${projectId}/board/undo`)
        .expect(400);
      expect(emptyUndo.body.code).toBe('NOTHING_TO_UNDO');
    });

    it('отклоняет redo после чужих PATCH (409) и DELETE (404) и удаляет сломанные команды из стека повтора', async () => {
      const patchedTask = await createTask(head, projectId, {
        title: 'Задача для PATCH',
        stage: Stage.IN_PROGRESS,
      });
      const deletedTask = await createTask(head, projectId, {
        title: 'Задача для DELETE',
        stage: Stage.IN_PROGRESS,
      });
      const validTask = await createTask(head, projectId, {
        title: 'Целая задача',
        stage: Stage.IN_PROGRESS,
      });

      await member.agent
        .post(`/api/projects/${projectId}/tasks/${patchedTask.id}/move`)
        .send({ expectedVersion: 0, toStage: Stage.TODO })
        .expect(200);
      await member.agent
        .post(`/api/projects/${projectId}/tasks/${deletedTask.id}/move`)
        .send({ expectedVersion: 0, toStage: Stage.DONE })
        .expect(200);
      await member.agent
        .post(`/api/projects/${projectId}/tasks/${validTask.id}/move`)
        .send({ expectedVersion: 0, toStage: Stage.REVISIONS })
        .expect(200);

      // Откатываем все три переноса, чтобы заполнить стек повтора: [patchedTask, deletedTask, validTask].
      await member.agent.post(`/api/projects/${projectId}/board/undo`).expect(200);
      await member.agent.post(`/api/projects/${projectId}/board/undo`).expect(200);
      const lastUndo = await member.agent
        .post(`/api/projects/${projectId}/board/undo`)
        .expect(200);
      expect(lastUndo.body.history).toEqual({ canUndo: false, canRedo: true });

      // Другой пользователь меняет первую задачу через PATCH и удаляет вторую.
      await head.agent
        .patch(`/api/projects/${projectId}/tasks/${patchedTask.id}`)
        .send({ expectedVersion: 2, title: 'Обновлена руководителем' })
        .expect(200);
      await head.agent.delete(`/api/projects/${projectId}/tasks/${deletedTask.id}`).expect(204);

      const patchConflictRedo = await member.agent
        .post(`/api/projects/${projectId}/board/redo`)
        .expect(409);
      expect(patchConflictRedo.body.code).toBe('TASK_VERSION_CONFLICT');
      const patchedPersisted = await prisma.task.findUniqueOrThrow({
        where: { id: patchedTask.id },
      });
      expect(patchedPersisted.stage).toBe(Stage.IN_PROGRESS);
      expect(patchedPersisted.version).toBe(3);
      expect(patchedPersisted.title).toBe('Обновлена руководителем');

      const deletedRedo = await member.agent
        .post(`/api/projects/${projectId}/board/redo`)
        .expect(404);
      expect(deletedRedo.body.code).toBe('TASK_NOT_FOUND');
      expect(await prisma.task.findUnique({ where: { id: deletedTask.id } })).toBeNull();

      // Обе сломанные команды удалены: следующий redo повторяет третью задачу.
      const validRedo = await member.agent
        .post(`/api/projects/${projectId}/board/redo`)
        .expect(200);
      expect(validRedo.body).toMatchObject({
        task: { id: validTask.id, stage: Stage.REVISIONS, version: 3 },
        history: { canUndo: true, canRedo: false },
      });

      const emptyRedo = await member.agent
        .post(`/api/projects/${projectId}/board/redo`)
        .expect(400);
      expect(emptyRedo.body.code).toBe('NOTHING_TO_REDO');
    });

    it('при одновременном PATCH одной версии возвращает 200 и 409 TASK_VERSION_CONFLICT', async () => {
      const task = await createTask(head, projectId, {
        title: 'Исходное название',
        stage: Stage.TODO,
      });

      const [firstRes, secondRes] = await Promise.all([
        head.agent
          .patch(`/api/projects/${projectId}/tasks/${task.id}`)
          .send({ expectedVersion: task.version, title: 'Версия первого руководителя' }),
        secondHead.agent
          .patch(`/api/projects/${projectId}/tasks/${task.id}`)
          .send({ expectedVersion: task.version, title: 'Версия второго руководителя' }),
      ]);

      const responses = [firstRes, secondRes];
      expect(responses.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 409]);

      const winner = responses.find(({ status }) => status === 200);
      const loser = responses.find(({ status }) => status === 409);
      expect(winner?.body.task).toMatchObject({
        id: task.id,
        version: task.version + 1,
      });
      expect(loser?.body.code).toBe('TASK_VERSION_CONFLICT');

      const persisted = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
      expect(persisted.version).toBe(task.version + 1);
      expect(persisted.title).toBe((winner?.body.task as TaskDto).title);
    });

    it('undo в колонку с занятым рангом избегает коллизии и позволяет вставить задачу между ними (200 OK)', async () => {
      const t1 = await createTask(head, projectId, { title: 'T1', stage: Stage.IN_PROGRESS });
      expect(t1.rank).toBe('a0');

      await head.agent
        .post(`/api/projects/${projectId}/tasks/${t1.id}/move`)
        .send({ expectedVersion: t1.version, toStage: Stage.REVISIONS })
        .expect(200);

      const t2 = await createTask(head, projectId, { title: 'T2', stage: Stage.IN_PROGRESS });
      expect(t2.rank).toBe('a0');

      const undoneT1 = await head.agent
        .post(`/api/projects/${projectId}/board/undo`)
        .expect(200);
      const restoredT1 = undoneT1.body.task as TaskDto;
      expect(restoredT1.id).toBe(t1.id);
      expect(restoredT1.stage).toBe(Stage.IN_PROGRESS);
      expect(restoredT1.rank).not.toBe(t2.rank);

      const t3 = await createTask(head, projectId, { title: 'T3', stage: Stage.TODO });
      const [first, second] = restoredT1.rank < t2.rank ? [restoredT1, t2] : [t2, restoredT1];

      const movedT3 = await head.agent
        .post(`/api/projects/${projectId}/tasks/${t3.id}/move`)
        .send({
          expectedVersion: t3.version,
          toStage: Stage.IN_PROGRESS,
          afterId: first.id,
          beforeId: second.id,
        })
        .expect(200);

      const persistedT3 = movedT3.body.task as TaskDto;
      const ranks = [first.rank, persistedT3.rank, second.rank];
      expect(new Set(ranks).size).toBe(3);
      expect(first.rank < persistedT3.rank && persistedT3.rank < second.rank).toBe(true);
    });
  });

  describe('Посторонний пользователь вне студии (T095)', () => {
    let head: TestUser;
    let member: TestUser;
    let secondMember: TestUser;
    let outsider: TestUser;
    let studioId: string;
    let projectId: string;

    beforeAll(async () => {
      await resetDatabase(app);
      head = await signUp(app, 'OutsiderTestHead');
      member = await signUp(app, 'OutsiderTestMember');
      secondMember = await signUp(app, 'OutsiderTestMemberTwo');
      outsider = await signUp(app, 'TrueOutsider');

      studioId = await createStudio(head, 'Закрытая студия');
      await addToStudio(head, studioId, member, StudioRole.MEMBER);
      await addToStudio(head, studioId, secondMember, StudioRole.MEMBER);

      projectId = await createProject(head, studioId, { title: 'Закрытый проект' });
      await connect(head, projectId, member);
    });

    it('возвращает 403 STUDIO_ACCESS_DENIED на маршрутах чужой студии и не меняет БД', async () => {
      const studioBefore = await prisma.studio.findUniqueOrThrow({ where: { id: studioId } });
      const membersBefore = await prisma.studioMember.findMany({
        where: { studioId },
        orderBy: { userId: 'asc' },
      });

      const denied = await Promise.all([
        outsider.agent.get(`/api/studios/${studioId}/projects`).expect(403),
        outsider.agent.patch(`/api/studios/${studioId}`).send({ name: 'Чужое имя' }).expect(403),
        outsider.agent
          .patch(`/api/studios/${studioId}/members/${member.id}`)
          .send({ role: StudioRole.HEAD })
          .expect(403),
        outsider.agent.delete(`/api/studios/${studioId}/members/${member.id}`).expect(403),
      ]);

      for (const response of denied) {
        expect(response.body.code).toBe('STUDIO_ACCESS_DENIED');
      }

      const studioAfter = await prisma.studio.findUniqueOrThrow({ where: { id: studioId } });
      const membersAfter = await prisma.studioMember.findMany({
        where: { studioId },
        orderBy: { userId: 'asc' },
      });
      expect(studioAfter).toEqual(studioBefore);
      expect(membersAfter).toEqual(membersBefore);
    });

    it('возвращает 403 PROJECT_ACCESS_DENIED на маршрутах чужого проекта и доски и не меняет БД', async () => {
      const projectBefore = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
      const membersBefore = await prisma.projectMember.findMany({
        where: { projectId },
        orderBy: { userId: 'asc' },
      });

      const denied = await Promise.all([
        outsider.agent
          .patch(`/api/projects/${projectId}`)
          .send({ title: 'Чужое название' })
          .expect(403),
        outsider.agent.get(`/api/projects/${projectId}/members`).expect(403),
        outsider.agent
          .post(`/api/projects/${projectId}/members`)
          .send({ userId: secondMember.id })
          .expect(403),
        outsider.agent.delete(`/api/projects/${projectId}/members/${member.id}`).expect(403),
        outsider.agent.post(`/api/projects/${projectId}/board/undo`).expect(403),
        outsider.agent.post(`/api/projects/${projectId}/board/redo`).expect(403),
      ]);

      for (const response of denied) {
        expect(response.body.code).toBe('PROJECT_ACCESS_DENIED');
      }

      const projectAfter = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
      const membersAfter = await prisma.projectMember.findMany({
        where: { projectId },
        orderBy: { userId: 'asc' },
      });
      expect(projectAfter).toEqual(projectBefore);
      expect(membersAfter).toEqual(membersBefore);
    });
  });
});
