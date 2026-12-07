import { INestApplication } from '@nestjs/common';

import { BoardDto, ProjectAction, Stage, StudioRole, TaskDto, TaskType } from '@hlopushka/shared';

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

const STUDIO_NAME = 'Кадр';
const PROJECT_TITLE = 'Клип';
const TASK_BODY = { title: 'Снять интервью', type: TaskType.SHOOTING, stage: Stage.PREPRODUCTION };

describe('Права роли MEMBER на сервере (US5, FR-011)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let head: TestUser;
  let member: TestUser;
  let secondMember: TestUser;
  let stranger: TestUser;
  let studioId: string;
  let projectId: string;
  let task: TaskDto;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await resetDatabase(app);

    head = await signUp(app, 'Head');
    member = await signUp(app, 'Member');
    secondMember = await signUp(app, 'SecondMember');
    stranger = await signUp(app, 'Stranger');

    studioId = await createStudio(head, STUDIO_NAME);
    await addToStudio(head, studioId, member, StudioRole.MEMBER);
    await addToStudio(head, studioId, secondMember, StudioRole.MEMBER);

    projectId = await createProject(head, studioId, { title: PROJECT_TITLE });
    await connect(head, projectId, member);

    const created = await head.agent.post(`/api/projects/${projectId}/tasks`).send(TASK_BODY).expect(201);
    task = created.body.task as TaskDto;
  });

  it('запрещает MEMBER создание, редактирование и удаление задач (403 ROLE_FORBIDDEN) и не меняет БД', async () => {
    const tasksBefore = await prisma.task.findMany({ orderBy: { id: 'asc' } });

    const denied = await Promise.all([
      member.agent.post(`/api/projects/${projectId}/tasks`).send({ title: 'Чужая задача', type: TaskType.EDITING }).expect(403),
      member.agent
        .patch(`/api/projects/${projectId}/tasks/${task.id}`)
        .send({ expectedVersion: task.version, title: 'Новое название' })
        .expect(403),
      member.agent.delete(`/api/projects/${projectId}/tasks/${task.id}`).expect(403),
    ]);

    for (const response of denied) {
      expect(response.body).toMatchObject({
        code: 'ROLE_FORBIDDEN',
        value: { role: StudioRole.MEMBER, action: ProjectAction.MANAGE_TASKS },
      });
    }

    const tasksAfter = await prisma.task.findMany({ orderBy: { id: 'asc' } });
    expect(tasksAfter).toEqual(tasksBefore);
  });

  it('запрещает MEMBER все управленческие маршруты студии и проекта (403 ROLE_FORBIDDEN) и не меняет БД', async () => {
    const studioBefore = await prisma.studio.findUniqueOrThrow({ where: { id: studioId } });
    const studioMembersBefore = await prisma.studioMember.findMany({
      where: { studioId },
      orderBy: { userId: 'asc' },
    });
    const projectsBefore = await prisma.project.findMany({
      where: { studioId },
      orderBy: { id: 'asc' },
    });
    const projectMembersBefore = await prisma.projectMember.findMany({
      where: { projectId },
      orderBy: { userId: 'asc' },
    });

    const denied = await Promise.all([
      member.agent.patch(`/api/studios/${studioId}`).send({ name: 'Переименованная' }).expect(403),
      member.agent
        .post(`/api/studios/${studioId}/members`)
        .send({ email: stranger.email, role: StudioRole.MEMBER })
        .expect(403),
      member.agent
        .patch(`/api/studios/${studioId}/members/${member.id}`)
        .send({ role: StudioRole.HEAD })
        .expect(403),
      member.agent.delete(`/api/studios/${studioId}/members/${head.id}`).expect(403),
      member.agent.delete(`/api/studios/${studioId}/members/${secondMember.id}`).expect(403),
      member.agent.post(`/api/studios/${studioId}/projects`).send({ title: 'Несанкционированный проект' }).expect(403),
      member.agent.patch(`/api/projects/${projectId}`).send({ title: 'Другое название' }).expect(403),
      member.agent.post(`/api/projects/${projectId}/members`).send({ userId: secondMember.id }).expect(403),
      member.agent.delete(`/api/projects/${projectId}/members/${head.id}`).expect(403),
    ]);

    for (const response of denied) {
      expect(response.body).toMatchObject({
        code: 'ROLE_FORBIDDEN',
        value: { role: StudioRole.MEMBER, action: ProjectAction.MANAGE },
      });
    }

    const studioAfter = await prisma.studio.findUniqueOrThrow({ where: { id: studioId } });
    const studioMembersAfter = await prisma.studioMember.findMany({
      where: { studioId },
      orderBy: { userId: 'asc' },
    });
    const projectsAfter = await prisma.project.findMany({
      where: { studioId },
      orderBy: { id: 'asc' },
    });
    const projectMembersAfter = await prisma.projectMember.findMany({
      where: { projectId },
      orderBy: { userId: 'asc' },
    });

    expect(studioAfter.name).toBe(STUDIO_NAME);
    expect(studioAfter).toEqual(studioBefore);
    expect(studioMembersAfter).toEqual(studioMembersBefore);
    expect(projectsAfter).toEqual(projectsBefore);
    expect(projectMembersAfter).toEqual(projectMembersBefore);
  });

  it('разрешает подключённому MEMBER чтение доски, перенос карточек, undo и redo (200 OK)', async () => {
    const boardRes = await member.agent.get(`/api/projects/${projectId}/board`).expect(200);
    const board = boardRes.body as BoardDto;
    expect(board.columns.find(({ stage }) => stage === Stage.PREPRODUCTION)?.tasks).toEqual([task]);
    expect(board.history).toEqual({ canUndo: false, canRedo: false });

    const moved = await member.agent
      .post(`/api/projects/${projectId}/tasks/${task.id}/move`)
      .send({ expectedVersion: task.version, toStage: Stage.SHOOTING })
      .expect(200);
    expect(moved.body).toMatchObject({
      task: { id: task.id, stage: Stage.SHOOTING, version: task.version + 1 },
      history: { canUndo: true, canRedo: false },
    });

    const undone = await member.agent.post(`/api/projects/${projectId}/board/undo`).expect(200);
    expect(undone.body).toMatchObject({
      task: { id: task.id, stage: Stage.PREPRODUCTION },
      history: { canUndo: false, canRedo: true },
    });

    const redone = await member.agent.post(`/api/projects/${projectId}/board/redo`).expect(200);
    expect(redone.body).toMatchObject({
      task: { id: task.id, stage: Stage.SHOOTING },
      history: { canUndo: true, canRedo: false },
    });
  });
});
