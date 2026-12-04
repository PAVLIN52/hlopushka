import { INestApplication } from '@nestjs/common';
import request from 'supertest';

import { StudioRole } from '@hlopushka/shared';

import { PrismaService } from '../src/infrastructure/prisma/prisma.service';

import { addToStudio, connect, createProject, createStudio, createTestApp, resetDatabase, signUp, TestUser } from './helpers/test-app';

const MISSING_ID = '11111111-1111-4111-8111-111111111111';

describe('Проекты студии и доступ к ним (US2, FR-007, FR-009, FR-011)', () => {
  let app: INestApplication;
  let anya: TestUser;
  let borya: TestUser;
  let studioId: string;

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
    studioId = await createStudio(anya);
  });

  const projectsUrl = (): string => `/api/studios/${studioId}/projects`;

  describe('без входа', () => {
    it.each([
      ['GET', `/api/studios/${MISSING_ID}/projects`],
      ['POST', `/api/studios/${MISSING_ID}/projects`],
      ['GET', `/api/projects/${MISSING_ID}`],
    ])('%s %s → 401 AUTH_REQUIRED', async (method, url) => {
      const res = await request(app.getHttpServer())[method === 'GET' ? 'get' : 'post'](url).expect(401);
      expect(res.body.code).toBe('AUTH_REQUIRED');
    });
  });

  describe('создание', () => {
    it('проект попадает в студию, создатель подключается, поля нормализуются', async () => {
      const res = await anya.agent
        .post(projectsUrl())
        .send({ title: '  Клип для группы  ', description: 'Съёмка в студии', dueDate: '2026-12-31' })
        .expect(201);

      expect(res.body).toMatchObject({
        title: 'Клип для группы',
        description: 'Съёмка в студии',
        dueDate: '2026-12-31',
        studioId,
        myRole: StudioRole.HEAD,
      });
      const member = await app
        .get(PrismaService)
        .projectMember.findUnique({ where: { projectId_userId: { projectId: res.body.id, userId: anya.id } } });
      expect(member).not.toBeNull();
    });

    it('необязательные поля можно не передавать', async () => {
      const res = await anya.agent.post(projectsUrl()).send({ title: 'Реклама' }).expect(201);
      expect(res.body).toMatchObject({ description: null, dueDate: null });
    });

    it.each([
      ['пустое название', { title: '   ' }, 'title'],
      ['название длиннее 200 символов', { title: 'я'.repeat(201) }, 'title'],
      ['несуществующая дата', { title: 'X', dueDate: '2026-02-30' }, 'dueDate'],
      ['дата со временем', { title: 'X', dueDate: '2026-12-31T10:00:00Z' }, 'dueDate'],
      ['лишнее поле', { title: 'X', studioId: MISSING_ID }, 'studioId'],
    ])('%s → 400 VALIDATION', async (_, body, field) => {
      const res = await anya.agent.post(projectsUrl()).send(body).expect(400);
      expect(res.body.code).toBe('VALIDATION');
      expect(res.body.value).toEqual(expect.arrayContaining([expect.objectContaining({ field })]));
    });

    it('сотрудник не может создать проект → 403 ROLE_FORBIDDEN', async () => {
      await addToStudio(anya, studioId, borya);
      const res = await borya.agent.post(projectsUrl()).send({ title: 'Свой' }).expect(403);
      expect(res.body).toMatchObject({ code: 'ROLE_FORBIDDEN', value: { role: StudioRole.MEMBER, action: 'MANAGE' } });
    });

    it('посторонний → 403 STUDIO_ACCESS_DENIED', async () => {
      expect((await borya.agent.post(projectsUrl()).send({ title: 'X' }).expect(403)).body.code).toBe('STUDIO_ACCESS_DENIED');
    });
  });

  describe('список (FR-007)', () => {
    it('руководитель видит все проекты студии, сотрудник — только подключённые', async () => {
      await addToStudio(anya, studioId, borya);
      const clip = await createProject(anya, studioId, { title: 'Клип' });
      await createProject(anya, studioId, { title: 'Реклама' });
      await connect(anya, clip, borya);
      const other = await createStudio(borya, 'Монтажка');
      await createProject(borya, other, { title: 'Фильм Бори' });

      const anyaList = (await anya.agent.get(projectsUrl()).expect(200)).body as Array<Record<string, unknown>>;
      const boryaList = (await borya.agent.get(projectsUrl()).expect(200)).body as Array<Record<string, unknown>>;

      expect(anyaList.map((p) => p.title).sort()).toEqual(['Клип', 'Реклама']);
      expect(boryaList).toEqual([expect.objectContaining({ title: 'Клип', studioId, myRole: StudioRole.MEMBER, membersCount: 2 })]);
    });

    it('руководитель видит проект, к которому не подключён', async () => {
      await addToStudio(anya, studioId, borya, StudioRole.HEAD);
      const clip = await createProject(anya, studioId);

      expect((await borya.agent.get(projectsUrl()).expect(200)).body).toEqual([expect.objectContaining({ id: clip, membersCount: 1 })]);
      expect((await borya.agent.get(`/api/projects/${clip}`).expect(200)).body.myRole).toBe(StudioRole.HEAD);
    });

    it('сотрудник без проектов видит пустой список', async () => {
      await addToStudio(anya, studioId, borya);
      await createProject(anya, studioId);
      expect((await borya.agent.get(projectsUrl()).expect(200)).body).toEqual([]);
    });
  });

  describe('просмотр', () => {
    it('подключённый сотрудник видит проект и свою роль в студии', async () => {
      await addToStudio(anya, studioId, borya);
      const id = await createProject(anya, studioId);
      await connect(anya, id, borya);

      expect((await anya.agent.get(`/api/projects/${id}`).expect(200)).body).toMatchObject({ studioId, myRole: StudioRole.HEAD });
      expect((await borya.agent.get(`/api/projects/${id}`).expect(200)).body.myRole).toBe(StudioRole.MEMBER);
    });

    it('сотрудник, не подключённый к проекту, → 403 PROJECT_ACCESS_DENIED', async () => {
      await addToStudio(anya, studioId, borya);
      const id = await createProject(anya, studioId);
      expect((await borya.agent.get(`/api/projects/${id}`).expect(403)).body.code).toBe('PROJECT_ACCESS_DENIED');
    });

    it('посторонний → 403 PROJECT_ACCESS_DENIED (сценарий US2-6)', async () => {
      const id = await createProject(anya, studioId);
      expect((await borya.agent.get(`/api/projects/${id}`).expect(403)).body.code).toBe('PROJECT_ACCESS_DENIED');
    });

    it.each([
      ['несуществующий проект', MISSING_ID],
      ['некорректный id', 'not-a-uuid'],
    ])('%s → 404 PROJECT_NOT_FOUND', async (_, id) => {
      expect((await anya.agent.get(`/api/projects/${id}`).expect(404)).body.code).toBe('PROJECT_NOT_FOUND');
    });
  });

  describe('изменение', () => {
    it('руководитель меняет название, очищает описание и задаёт дату', async () => {
      const id = await createProject(anya, studioId, { title: 'Клип', description: 'Черновик' });

      const res = await anya.agent
        .patch(`/api/projects/${id}`)
        .send({ title: 'Клип v2', description: null, dueDate: '2027-01-15' })
        .expect(200);

      expect(res.body).toMatchObject({ title: 'Клип v2', description: null, dueDate: '2027-01-15', myRole: StudioRole.HEAD });
    });

    it('пустое тело ничего не меняет', async () => {
      const id = await createProject(anya, studioId, { title: 'Клип', dueDate: '2026-12-31' });
      const res = await anya.agent.patch(`/api/projects/${id}`).send({}).expect(200);
      expect(res.body).toMatchObject({ title: 'Клип', dueDate: '2026-12-31' });
    });

    it('название нельзя очистить', async () => {
      const id = await createProject(anya, studioId);
      expect((await anya.agent.patch(`/api/projects/${id}`).send({ title: null }).expect(400)).body.code).toBe('VALIDATION');
    });

    it('подключённый сотрудник → 403 ROLE_FORBIDDEN, проект не меняется', async () => {
      await addToStudio(anya, studioId, borya);
      const id = await createProject(anya, studioId, { title: 'Клип' });
      await connect(anya, id, borya);

      const res = await borya.agent.patch(`/api/projects/${id}`).send({ title: 'Взлом' }).expect(403);
      expect(res.body).toMatchObject({ code: 'ROLE_FORBIDDEN', value: { role: StudioRole.MEMBER, action: 'MANAGE' } });
      expect((await anya.agent.get(`/api/projects/${id}`).expect(200)).body.title).toBe('Клип');
    });
  });
});
