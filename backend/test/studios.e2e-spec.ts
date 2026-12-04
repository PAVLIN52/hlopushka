import { INestApplication } from '@nestjs/common';
import request from 'supertest';

import { StudioRole } from '@hlopushka/shared';

import { PrismaService } from '../src/infrastructure/prisma/prisma.service';

import { addToStudio, connect, createProject, createStudio, createTestApp, resetDatabase, signUp, TestUser } from './helpers/test-app';

const MISSING_ID = '11111111-1111-4111-8111-111111111111';

describe('Студии и их состав (US2, FR-006…FR-008, FR-010, FR-011)', () => {
  let app: INestApplication;
  let anya: TestUser;
  let borya: TestUser;
  let vika: TestUser;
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
    vika = await signUp(app, 'Vika');
    studioId = await createStudio(anya);
  });

  const membersUrl = (userId?: string): string => `/api/studios/${studioId}/members${userId ? `/${userId}` : ''}`;

  const roleOf = async (user: TestUser): Promise<StudioRole | undefined> => {
    const members = (await anya.agent.get(membersUrl()).expect(200)).body as Array<{ user: { id: string }; role: StudioRole }>;
    return members.find((m) => m.user.id === user.id)?.role;
  };

  describe('без входа', () => {
    it.each([
      ['GET', '/api/studios'],
      ['POST', '/api/studios'],
      ['GET', `/api/studios/${MISSING_ID}`],
    ])('%s %s → 401 AUTH_REQUIRED', async (method, url) => {
      const res = await request(app.getHttpServer())[method === 'GET' ? 'get' : 'post'](url).expect(401);
      expect(res.body.code).toBe('AUTH_REQUIRED');
    });
  });

  describe('создание и список', () => {
    it('создатель становится руководителем, название обрезается', async () => {
      const res = await borya.agent.post('/api/studios').send({ name: '  Монтажка  ' }).expect(201);

      expect(res.body).toEqual({ id: expect.any(String), name: 'Монтажка', myRole: StudioRole.HEAD, createdAt: expect.any(String) });
    });

    it.each([
      ['пустое название', { name: '  ' }],
      ['название длиннее 100 символов', { name: 'я'.repeat(101) }],
      ['нет названия', {}],
    ])('%s → 400 VALIDATION', async (_, body) => {
      const res = await anya.agent.post('/api/studios').send(body).expect(400);
      expect(res.body.code).toBe('VALIDATION');
    });

    it('пользователь без студии видит пустой список', async () => {
      expect((await borya.agent.get('/api/studios').expect(200)).body).toEqual([]);
    });

    it('список: только свои студии, с ролью и числом видимых проектов (FR-007)', async () => {
      await addToStudio(anya, studioId, borya);
      const clip = await createProject(anya, studioId, { title: 'Клип' });
      await createProject(anya, studioId, { title: 'Реклама' });
      await connect(anya, clip, borya);
      await createStudio(vika, 'Чужая');

      const anyaList = (await anya.agent.get('/api/studios').expect(200)).body;
      const boryaList = (await borya.agent.get('/api/studios').expect(200)).body;

      expect(anyaList).toEqual([expect.objectContaining({ id: studioId, myRole: StudioRole.HEAD, membersCount: 2, projectsCount: 2 })]);
      expect(boryaList).toEqual([expect.objectContaining({ id: studioId, myRole: StudioRole.MEMBER, membersCount: 2, projectsCount: 1 })]);
    });

    it('пользователь может состоять в нескольких студиях', async () => {
      const other = await createStudio(borya, 'Монтажка');
      await addToStudio(anya, studioId, borya);

      const list = (await borya.agent.get('/api/studios').expect(200)).body as Array<{ id: string; myRole: StudioRole }>;
      expect(list.map((s) => [s.id, s.myRole])).toEqual([
        [other, StudioRole.HEAD],
        [studioId, StudioRole.MEMBER],
      ]);
    });
  });

  describe('просмотр и переименование', () => {
    it('сотрудник видит студию со своей ролью', async () => {
      await addToStudio(anya, studioId, borya);
      expect((await borya.agent.get(`/api/studios/${studioId}`).expect(200)).body).toMatchObject({ name: 'Кадр', myRole: StudioRole.MEMBER });
    });

    it('руководитель переименовывает студию', async () => {
      const res = await anya.agent.patch(`/api/studios/${studioId}`).send({ name: 'Кадр 2' }).expect(200);
      expect(res.body).toMatchObject({ name: 'Кадр 2', myRole: StudioRole.HEAD });
    });

    it('сотрудник не может переименовать → 403 ROLE_FORBIDDEN', async () => {
      await addToStudio(anya, studioId, borya);
      const res = await borya.agent.patch(`/api/studios/${studioId}`).send({ name: 'Взлом' }).expect(403);
      expect(res.body).toMatchObject({ code: 'ROLE_FORBIDDEN', value: { role: StudioRole.MEMBER, action: 'MANAGE' } });
    });

    it('посторонний → 403 STUDIO_ACCESS_DENIED', async () => {
      expect((await borya.agent.get(`/api/studios/${studioId}`).expect(403)).body.code).toBe('STUDIO_ACCESS_DENIED');
      expect((await borya.agent.get(membersUrl()).expect(403)).body.code).toBe('STUDIO_ACCESS_DENIED');
    });

    it.each([
      ['несуществующая студия', MISSING_ID],
      ['некорректный id', 'not-a-uuid'],
    ])('%s → 404 STUDIO_NOT_FOUND', async (_, id) => {
      expect((await anya.agent.get(`/api/studios/${id}`).expect(404)).body.code).toBe('STUDIO_NOT_FOUND');
    });
  });

  describe('добавление по email', () => {
    it('по умолчанию сотрудником, email нормализуется', async () => {
      const res = await anya.agent.post(membersUrl()).send({ email: `  ${borya.email.toUpperCase()} ` }).expect(201);

      expect(res.body).toEqual({
        user: { id: borya.id, name: 'Borya', email: borya.email },
        role: StudioRole.MEMBER,
        joinedAt: expect.any(String),
      });
    });

    it('незарегистрированный email → 404 USER_NOT_FOUND', async () => {
      expect((await anya.agent.post(membersUrl()).send({ email: 'nobody@x.ru' }).expect(404)).body.code).toBe('USER_NOT_FOUND');
    });

    it('повторное добавление → 400 MEMBER_ALREADY_EXISTS, роль не меняется', async () => {
      await addToStudio(anya, studioId, borya);
      const res = await anya.agent.post(membersUrl()).send({ email: borya.email, role: StudioRole.HEAD }).expect(400);
      expect(res.body.code).toBe('MEMBER_ALREADY_EXISTS');
      expect(await roleOf(borya)).toBe(StudioRole.MEMBER);
    });

    it.each([
      ['некорректный email', { email: 'not-an-email' }, 'email'],
      ['неизвестная роль', { email: 'b@x.ru', role: 'PRODUCER' }, 'role'],
    ])('%s → 400 VALIDATION', async (_, body, field) => {
      const res = await anya.agent.post(membersUrl()).send(body).expect(400);
      expect(res.body.code).toBe('VALIDATION');
      expect(res.body.value).toEqual(expect.arrayContaining([expect.objectContaining({ field })]));
    });
  });

  describe('смена роли (FR-008, FR-010)', () => {
    it('назначенный руководитель сразу получает права', async () => {
      await addToStudio(anya, studioId, borya);

      const res = await anya.agent.patch(membersUrl(borya.id)).send({ role: StudioRole.HEAD }).expect(200);

      expect(res.body.role).toBe(StudioRole.HEAD);
      await borya.agent.patch(`/api/studios/${studioId}`).send({ name: 'Кадр Бори' }).expect(200);
    });

    it('единственный руководитель не может снять с себя роль → 400 LAST_HEAD', async () => {
      const res = await anya.agent.patch(membersUrl(anya.id)).send({ role: StudioRole.MEMBER }).expect(400);
      expect(res.body.code).toBe('LAST_HEAD');
      expect(await roleOf(anya)).toBe(StudioRole.HEAD);
    });

    it('два руководителя одновременно снимают друг с друга роль — один руководитель остаётся', async () => {
      await addToStudio(anya, studioId, borya, StudioRole.HEAD);

      const results = await Promise.all([
        anya.agent.patch(membersUrl(borya.id)).send({ role: StudioRole.MEMBER }),
        borya.agent.patch(membersUrl(anya.id)).send({ role: StudioRole.MEMBER }),
      ]);

      const heads = await app.get(PrismaService).studioMember.count({ where: { studioId, role: StudioRole.HEAD } });
      expect(heads).toBe(1);
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    });

    it.each([
      ['не в студии', () => vika.id],
      ['несуществующий id', () => MISSING_ID],
      ['некорректный id', () => 'not-a-uuid'],
    ])('%s → 404 MEMBER_NOT_FOUND', async (_, userId) => {
      const res = await anya.agent.patch(membersUrl(userId())).send({ role: StudioRole.HEAD }).expect(404);
      expect(res.body.code).toBe('MEMBER_NOT_FOUND');
    });
  });

  describe('удаление из студии', () => {
    it('человек теряет доступ ко всем проектам студии, его задачи остаются без исполнителя', async () => {
      await addToStudio(anya, studioId, borya);
      const projectId = await createProject(anya, studioId);
      await connect(anya, projectId, borya);
      const prisma = app.get(PrismaService);
      const task = await prisma.task.create({
        data: { projectId, title: 'Снять интервью', type: 'SHOOTING', stage: 'PREPRODUCTION', rank: 'a0', assigneeId: borya.id, authorId: anya.id },
      });

      await anya.agent.delete(membersUrl(borya.id)).expect(204);

      expect((await borya.agent.get(`/api/projects/${projectId}`).expect(403)).body.code).toBe('PROJECT_ACCESS_DENIED');
      expect((await borya.agent.get('/api/studios').expect(200)).body).toEqual([]);
      expect(await prisma.projectMember.count({ where: { userId: borya.id } })).toBe(0);
      expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ assigneeId: null, version: task.version + 1 });
    });

    it('удаление из одной студии не трогает участие в проектах другой', async () => {
      const other = await createStudio(vika, 'Монтажка');
      await addToStudio(vika, other, borya);
      const otherProject = await createProject(vika, other);
      await connect(vika, otherProject, borya);
      await addToStudio(anya, studioId, borya);

      await anya.agent.delete(membersUrl(borya.id)).expect(204);

      await borya.agent.get(`/api/projects/${otherProject}`).expect(200);
    });

    it('единственного руководителя удалить нельзя → 400 LAST_HEAD', async () => {
      expect((await anya.agent.delete(membersUrl(anya.id)).expect(400)).body.code).toBe('LAST_HEAD');
    });

    it('руководитель может уйти, если есть другой руководитель', async () => {
      await addToStudio(anya, studioId, borya, StudioRole.HEAD);
      await anya.agent.delete(membersUrl(anya.id)).expect(204);
      expect((await anya.agent.get('/api/studios').expect(200)).body).toEqual([]);
    });
  });

  describe('права (FR-011)', () => {
    it('сотрудник не управляет составом → 403 ROLE_FORBIDDEN, данные не меняются', async () => {
      await addToStudio(anya, studioId, borya);
      await addToStudio(anya, studioId, vika);

      const attempts = await Promise.all([
        borya.agent.post(membersUrl()).send({ email: 'someone@x.ru' }),
        borya.agent.patch(membersUrl(vika.id)).send({ role: StudioRole.HEAD }),
        borya.agent.delete(membersUrl(vika.id)),
      ]);

      for (const res of attempts) {
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('ROLE_FORBIDDEN');
      }
      expect(await roleOf(vika)).toBe(StudioRole.MEMBER);
    });

    it('посторонний не может добавить себя → 403 STUDIO_ACCESS_DENIED', async () => {
      const res = await borya.agent.post(membersUrl()).send({ email: borya.email, role: StudioRole.HEAD }).expect(403);
      expect(res.body.code).toBe('STUDIO_ACCESS_DENIED');
    });
  });
});
