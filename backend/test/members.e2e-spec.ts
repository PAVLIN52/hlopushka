import { INestApplication } from '@nestjs/common';
import request from 'supertest';

import { Stage, StudioRole, TaskType } from '@hlopushka/shared';

import { PrismaService } from '../src/infrastructure/prisma/prisma.service';

import { addToStudio, connect, createProject, createStudio, createTestApp, resetDatabase, signUp, TestUser } from './helpers/test-app';

const MISSING_ID = '11111111-1111-4111-8111-111111111111';

describe('Участники проекта (US2, FR-009, FR-011)', () => {
  let app: INestApplication;
  let anya: TestUser;
  let borya: TestUser;
  let vika: TestUser;
  let studioId: string;
  let projectId: string;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase(app);
    anya = await signUp(app, 'Anya');
    borya = await signUp(app, 'Borya');
    vika = await signUp(app, 'Vika');
    studioId = await createStudio(anya);
    await addToStudio(anya, studioId, borya);
    await addToStudio(anya, studioId, vika);
    projectId = await createProject(anya, studioId);
  });

  const membersUrl = (userId?: string): string => `/api/projects/${projectId}/members${userId ? `/${userId}` : ''}`;

  const memberIds = async (): Promise<string[]> =>
    ((await anya.agent.get(membersUrl()).expect(200)).body as Array<{ user: { id: string } }>).map((m) => m.user.id);

  describe('список', () => {
    it('создатель подключён к проекту, ролей в проекте нет', async () => {
      const res = await anya.agent.get(membersUrl()).expect(200);
      expect(res.body).toEqual([{ user: { id: anya.id, name: 'Anya', email: anya.email }, joinedAt: expect.any(String) }]);
    });

    it('подключённый сотрудник видит состав в порядке подключения', async () => {
      await connect(anya, projectId, borya);
      await connect(anya, projectId, vika);

      const res = await vika.agent.get(membersUrl()).expect(200);
      expect(res.body.map((m: { user: { id: string } }) => m.user.id)).toEqual([anya.id, borya.id, vika.id]);
    });

    it('сотрудник, не подключённый к проекту, → 403 PROJECT_ACCESS_DENIED', async () => {
      expect((await borya.agent.get(membersUrl()).expect(403)).body.code).toBe('PROJECT_ACCESS_DENIED');
    });
  });

  describe('подключение (сценарий quickstart №4)', () => {
    it('сотрудник сразу видит проект в списке студии', async () => {
      const res = await anya.agent.post(membersUrl()).send({ userId: borya.id }).expect(201);

      expect(res.body).toEqual({ user: { id: borya.id, name: 'Borya', email: borya.email }, joinedAt: expect.any(String) });
      const list = (await borya.agent.get(`/api/studios/${studioId}/projects`).expect(200)).body;
      expect(list).toEqual([expect.objectContaining({ id: projectId, myRole: StudioRole.MEMBER, membersCount: 2 })]);
    });

    it('человек не из студии → 400 NOT_STUDIO_MEMBER', async () => {
      const stranger = await signUp(app, 'Stranger');
      const res = await anya.agent.post(membersUrl()).send({ userId: stranger.id }).expect(400);
      expect(res.body.code).toBe('NOT_STUDIO_MEMBER');
    });

    it('несуществующий пользователь → 400 NOT_STUDIO_MEMBER', async () => {
      expect((await anya.agent.post(membersUrl()).send({ userId: MISSING_ID }).expect(400)).body.code).toBe('NOT_STUDIO_MEMBER');
    });

    it('повторное подключение → 400 MEMBER_ALREADY_EXISTS', async () => {
      await connect(anya, projectId, borya);
      expect((await anya.agent.post(membersUrl()).send({ userId: borya.id }).expect(400)).body.code).toBe('MEMBER_ALREADY_EXISTS');
    });

    it.each([
      ['некорректный userId', { userId: 'not-a-uuid' }],
      ['нет userId', {}],
      ['старый формат с email и ролью', { email: 'b@x.ru', role: 'EDITOR' }],
    ])('%s → 400 VALIDATION', async (_, body) => {
      expect((await anya.agent.post(membersUrl()).send(body).expect(400)).body.code).toBe('VALIDATION');
    });

    it('смены роли участника проекта нет', async () => {
      await connect(anya, projectId, borya);
      await anya.agent.patch(membersUrl(borya.id)).send({ role: 'HEAD' }).expect(404);
    });
  });

  describe('отключение', () => {
    it('участник теряет доступ, его задачи остаются без исполнителя (сценарий quickstart №16)', async () => {
      await connect(anya, projectId, borya);
      const prisma = app.get(PrismaService);
      const task = await prisma.task.create({
        data: {
          projectId,
          title: 'Снять интервью',
          type: TaskType.SHOOTING,
          stage: Stage.PREPRODUCTION,
          rank: 'a0',
          assigneeId: borya.id,
          authorId: anya.id,
        },
      });

      await anya.agent.delete(membersUrl(borya.id)).expect(204);

      expect((await borya.agent.get(`/api/projects/${projectId}`).expect(403)).body.code).toBe('PROJECT_ACCESS_DENIED');
      expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ assigneeId: null, version: task.version + 1 });
      // В студии он остаётся.
      await borya.agent.get(`/api/studios/${studioId}`).expect(200);
    });

    it('руководитель может отключиться и сохраняет доступ к проекту через студию', async () => {
      await anya.agent.delete(membersUrl(anya.id)).expect(204);

      expect(await memberIds()).toEqual([]);
      await anya.agent.get(`/api/projects/${projectId}`).expect(200);
    });

    it.each([
      ['не подключён', () => vika.id],
      ['некорректный id', () => 'not-a-uuid'],
    ])('%s → 404 MEMBER_NOT_FOUND', async (_, userId) => {
      expect((await anya.agent.delete(membersUrl(userId())).expect(404)).body.code).toBe('MEMBER_NOT_FOUND');
    });
  });

  describe('права (FR-011, сценарий US2-5)', () => {
    it('подключённый сотрудник не управляет участниками → 403 ROLE_FORBIDDEN, состав не меняется', async () => {
      await connect(anya, projectId, borya);

      const attempts = await Promise.all([
        borya.agent.post(membersUrl()).send({ userId: vika.id }),
        borya.agent.delete(membersUrl(anya.id)),
      ]);

      for (const res of attempts) {
        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({ code: 'ROLE_FORBIDDEN', value: { role: StudioRole.MEMBER, action: 'MANAGE' } });
      }
      expect(await memberIds()).toEqual([anya.id, borya.id]);
    });

    it('без входа → 401 AUTH_REQUIRED', async () => {
      expect((await request(app.getHttpServer()).get(membersUrl()).expect(401)).body.code).toBe('AUTH_REQUIRED');
    });

    it('несуществующий проект → 404 PROJECT_NOT_FOUND', async () => {
      expect((await anya.agent.get(`/api/projects/${MISSING_ID}/members`).expect(404)).body.code).toBe('PROJECT_NOT_FOUND');
    });
  });
});
