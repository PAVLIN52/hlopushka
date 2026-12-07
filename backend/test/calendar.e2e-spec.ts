import { INestApplication } from '@nestjs/common';
import request from 'supertest';

import {
  CalendarSubscriptionDto,
  ProjectEventDto,
  RsvpStatus,
  Stage,
  StudioCalendarDto,
  StudioRole,
  TaskType,
} from '@hlopushka/shared';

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

describe('Календарь смен, RSVP, сводный календарь студии и webcal://-фид (002)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let head: TestUser;
  let member: TestUser;
  let otherMember: TestUser;
  let outsider: TestUser;
  let studioId: string;
  let projectA: string;
  let projectB: string;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await resetDatabase(app);

    head = await signUp(app, 'Аня');
    member = await signUp(app, 'Боря');
    otherMember = await signUp(app, 'Вика');
    outsider = await signUp(app, 'Чужой');

    studioId = await createStudio(head, 'Кадр');
    await addToStudio(head, studioId, member, StudioRole.MEMBER);
    await addToStudio(head, studioId, otherMember, StudioRole.MEMBER);

    projectA = await createProject(head, studioId, { title: 'Клип', dueDate: '2026-12-28' });
    projectB = await createProject(head, studioId, { title: 'Реклама' });
    await connect(head, projectA, member);
    // Вика состоит в студии, но подключена только к проекту B, а не к проекту A.
    await connect(head, projectB, otherMember);
  });

  describe('CRUD событий проекта, права и валидация', () => {
    it('HEAD создаёт, обновляет (с ростом sequence) и удаляет смену, а MEMBER и чужой не могут изменять', async () => {
      const createdRes = await head.agent
        .post(`/api/projects/${projectA}/events`)
        .send({
          title: 'Ночная смена в павильоне',
          description: 'Две камеры, свет 10 кВт',
          location: 'Павильон №3',
          startAt: '2026-12-15T10:00:00.000Z',
          endAt: '2026-12-15T18:00:00.000Z',
          participantIds: [head.id, member.id],
        })
        .expect(201);

      const created = createdRes.body as ProjectEventDto;
      expect(created.sequence).toBe(0);
      expect(created.participants).toHaveLength(2);
      expect(created.participants.every((p) => p.rsvpStatus === RsvpStatus.PENDING)).toBe(true);

      // Участник видит смену и может скачать .ics, но не может создавать/менять/удалять.
      const listRes = await member.agent.get(`/api/projects/${projectA}/events`).expect(200);
      expect((listRes.body as ProjectEventDto[]).map((e) => e.id)).toEqual([created.id]);

      await member.agent
        .post(`/api/projects/${projectA}/events`)
        .send({
          title: 'Неразрешённая смена',
          startAt: '2026-12-16T10:00:00.000Z',
          endAt: '2026-12-16T12:00:00.000Z',
        })
        .expect(403);
      await member.agent
        .patch(`/api/projects/${projectA}/events/${created.id}`)
        .send({ title: 'Взлом' })
        .expect(403);
      await member.agent.delete(`/api/projects/${projectA}/events/${created.id}`).expect(403);

      // Неподключённый сотрудник и чужой не видят события проекта.
      await otherMember.agent.get(`/api/projects/${projectA}/events`).expect(403);
      await outsider.agent.get(`/api/projects/${projectA}/events`).expect(403);

      // Боря подтверждает участие (RSVP).
      const rsvpRes = await member.agent
        .patch(`/api/projects/${projectA}/events/${created.id}/rsvp`)
        .send({ rsvpStatus: RsvpStatus.ACCEPTED })
        .expect(200);
      const afterRsvp = rsvpRes.body as ProjectEventDto;
      expect(afterRsvp.participants.find((p) => p.userId === member.id)?.rsvpStatus).toBe(RsvpStatus.ACCEPTED);

      // HEAD переносит смену — sequence растёт до 1, а RSVP Бори сохраняется.
      const updatedRes = await head.agent
        .patch(`/api/projects/${projectA}/events/${created.id}`)
        .send({
          startAt: '2026-12-16T10:00:00.000Z',
          endAt: '2026-12-16T19:00:00.000Z',
          location: 'Павильон №5',
          participantIds: [head.id, member.id],
        })
        .expect(200);
      const updated = updatedRes.body as ProjectEventDto;
      expect(updated.sequence).toBe(1);
      expect(updated.location).toBe('Павильон №5');
      expect(updated.participants.find((p) => p.userId === member.id)?.rsvpStatus).toBe(RsvpStatus.ACCEPTED);

      // Скачивание одиночного .ics-инвайта.
      const icsRes = await member.agent.get(`/api/projects/${projectA}/events/${created.id}/invite.ics`).expect(200);
      expect(icsRes.headers['content-type']).toContain('text/calendar');
      expect(icsRes.headers['cache-control']).toContain('no-store');
      expect(icsRes.text).toContain('BEGIN:VCALENDAR');
      expect(icsRes.text).toContain('METHOD:REQUEST');
      expect(icsRes.text).toContain(`UID:event-${created.id}@hlopushka`);
      expect(icsRes.text).toContain('SEQUENCE:1');
      expect(icsRes.text).toContain('PARTSTAT=ACCEPTED');

      // Удаление события.
      await head.agent.delete(`/api/projects/${projectA}/events/${created.id}`).expect(204);
      const emptyList = await head.agent.get(`/api/projects/${projectA}/events`).expect(200);
      expect(emptyList.body).toEqual([]);
    });

    it('валидирует интервал времени, состав участников и запрещает RSVP не-участнику события', async () => {
      // endAt <= startAt для обычного события → EVENT_TIME_INVALID.
      const badTime = await head.agent
        .post(`/api/projects/${projectA}/events`)
        .send({
          title: 'Битое время',
          startAt: '2026-12-15T18:00:00.000Z',
          endAt: '2026-12-15T10:00:00.000Z',
        })
        .expect(400);
      expect(badTime.body.code).toBe('EVENT_TIME_INVALID');

      // allDay допускает startAt === endAt.
      const allDayRes = await head.agent
        .post(`/api/projects/${projectA}/events`)
        .send({
          title: 'Скаут на весь день',
          startAt: '2026-12-20T00:00:00.000Z',
          endAt: '2026-12-20T00:00:00.000Z',
          allDay: true,
          participantIds: [head.id],
        })
        .expect(201);
      const allDayEvent = allDayRes.body as ProjectEventDto;

      // Боря подключён к проекту, но не привязан к этой смене → RSVP запрещён.
      const rsvpForbidden = await member.agent
        .patch(`/api/projects/${projectA}/events/${allDayEvent.id}/rsvp`)
        .send({ rsvpStatus: RsvpStatus.DECLINED })
        .expect(403);
      expect(rsvpForbidden.body.code).toBe('ROLE_FORBIDDEN');

      // Вика не подключена к projectA → нельзя добавить участником события в projectA.
      const badParticipant = await head.agent
        .post(`/api/projects/${projectA}/events`)
        .send({
          title: 'С чужим участником',
          startAt: '2026-12-21T10:00:00.000Z',
          endAt: '2026-12-21T12:00:00.000Z',
          participantIds: [otherMember.id],
        })
        .expect(400);
      expect(badParticipant.body.code).toBe('VALIDATION');
    });
  });

  describe('Сводный календарь студии', () => {
    it('HEAD видит все проекты студии, а MEMBER — только свои проекты и не может фильтровать по чужому', async () => {
      await head.agent
        .post(`/api/projects/${projectA}/events`)
        .send({
          title: 'Смена Клип',
          startAt: '2026-12-15T10:00:00.000Z',
          endAt: '2026-12-15T14:00:00.000Z',
          participantIds: [member.id],
        })
        .expect(201);

      await head.agent
        .post(`/api/projects/${projectB}/events`)
        .send({
          title: 'Смена Реклама',
          startAt: '2026-12-16T10:00:00.000Z',
          endAt: '2026-12-16T14:00:00.000Z',
          participantIds: [otherMember.id],
        })
        .expect(201);

      await head.agent
        .post(`/api/projects/${projectA}/tasks`)
        .send({
          title: 'Сдать монтаж клипа',
          type: TaskType.EDITING,
          stage: Stage.EDITING,
          assigneeId: member.id,
          deadline: '2026-12-17T18:00:00.000Z',
        })
        .expect(201);

      const headCal = (await head.agent.get(`/api/studios/${studioId}/calendar`).expect(200)).body as StudioCalendarDto;
      expect(headCal.projects).toHaveLength(2);
      expect(headCal.events.map((e) => e.title)).toEqual(['Смена Клип', 'Смена Реклама']);
      expect(headCal.deadlines.map((d) => d.title)).toEqual(['Сдать монтаж клипа']);

      const memberCal = (await member.agent.get(`/api/studios/${studioId}/calendar`).expect(200)).body as StudioCalendarDto;
      expect(memberCal.projects.map((p) => p.id)).toEqual([projectA]);
      expect(memberCal.events.map((e) => e.title)).toEqual(['Смена Клип']);
      expect(memberCal.deadlines.map((d) => d.title)).toEqual(['Сдать монтаж клипа']);
      expect(memberCal.projectDueDates).toEqual([
        { projectId: projectA, projectTitle: 'Клип', dueDate: '2026-12-28' },
      ]);

      // Попытка MEMBER отфильтровать по проекту B → 403.
      await member.agent.get(`/api/studios/${studioId}/calendar?projectId=${projectB}`).expect(403);
      // Чужой пользователь → 403.
      await outsider.agent.get(`/api/studios/${studioId}/calendar`).expect(403);
    });
  });

  describe('Персональный webcal://-фид, ротация токена и отзыв доступа', () => {
    it('включает только привязанные к пользователю смены и назначенные на него дедлайны, инвалидирует старый токен и очищается при удалении из проекта', async () => {
      // Смена 1: Боря привязан → должна попасть в фид Бори.
      const boryaEvent = (
        await head.agent
          .post(`/api/projects/${projectA}/events`)
          .send({
            title: 'Смена с Борей',
            startAt: '2026-12-18T09:00:00.000Z',
            endAt: '2026-12-18T17:00:00.000Z',
            participantIds: [head.id, member.id],
          })
          .expect(201)
      ).body as ProjectEventDto;

      // Смена 2: без участников → НЕ должна попасть в фид Бори.
      const unassignedEvent = (
        await head.agent
          .post(`/api/projects/${projectA}/events`)
          .send({
            title: 'Общая смена без участников',
            startAt: '2026-12-19T09:00:00.000Z',
            endAt: '2026-12-19T12:00:00.000Z',
            participantIds: [],
          })
          .expect(201)
      ).body as ProjectEventDto;

      // Смена 3: только Аня → НЕ должна попасть в фид Бори.
      const headOnlyEvent = (
        await head.agent
          .post(`/api/projects/${projectA}/events`)
          .send({
            title: 'Созвон только для Ани',
            startAt: '2026-12-20T09:00:00.000Z',
            endAt: '2026-12-20T10:00:00.000Z',
            participantIds: [head.id],
          })
          .expect(201)
      ).body as ProjectEventDto;

      // Задача 1: назначена Боре с дедлайном → должна попасть в фид Бори.
      const boryaTask = (
        await head.agent
          .post(`/api/projects/${projectA}/tasks`)
          .send({
            title: 'Дедлайн Бори',
            type: TaskType.SHOOTING,
            stage: Stage.SHOOTING,
            assigneeId: member.id,
            deadline: '2026-12-21T15:00:00.000Z',
          })
          .expect(201)
      ).body.task as { id: string };

      // Задача 2: назначена Ане → НЕ должна попасть в фид Бори.
      const headTask = (
        await head.agent
          .post(`/api/projects/${projectA}/tasks`)
          .send({
            title: 'Дедлайн Ани',
            type: TaskType.OTHER,
            stage: Stage.PREPRODUCTION,
            assigneeId: head.id,
            deadline: '2026-12-22T15:00:00.000Z',
          })
          .expect(201)
      ).body.task as { id: string };

      // Получаем персональную подписку Бори.
      const subRes = await member.agent.get('/api/calendar/subscription').expect(200);
      const sub = subRes.body as CalendarSubscriptionDto;
      expect(sub.feedUrl).toMatch(/\/api\/calendar\/[0-9a-f]{64}\.ics$/);
      expect(sub.webcalUrl.startsWith('webcal://')).toBe(true);
      expect(sub.googleCalendarUrl).toContain('https://calendar.google.com/calendar/r?cid=');

      const tokenPath = new URL(sub.feedUrl).pathname;

      // Публичный запрос без cookie (как из Apple/Google Calendar).
      const feedRes = await request(app.getHttpServer()).get(tokenPath).expect(200);
      expect(feedRes.headers['content-type']).toContain('text/calendar');
      expect(feedRes.headers['cache-control']).toContain('no-store');
      expect(feedRes.text).toContain('BEGIN:VCALENDAR');
      expect(feedRes.text).toContain('METHOD:PUBLISH');
      expect(feedRes.text).toContain(`UID:event-${boryaEvent.id}@hlopushka`);
      expect(feedRes.text).toContain(`UID:task-${boryaTask.id}@hlopushka`);
      expect(feedRes.text).toContain(`UID:project-due-${projectA}@hlopushka`);
      expect(feedRes.text).toContain('[Сдача проекта] Клип');

      // Скачивание файла ?download=1 отдаёт attachment.
      const downloadRes = await request(app.getHttpServer()).get(`${tokenPath}?download=1`).expect(200);
      expect(downloadRes.headers['content-disposition']).toContain('attachment');
      // Строгая проверка правила заказчика: чужие и непривязанные смены/задачи отсутствуют!
      expect(feedRes.text).not.toContain(`UID:event-${unassignedEvent.id}@hlopushka`);
      expect(feedRes.text).not.toContain(`UID:event-${headOnlyEvent.id}@hlopushka`);
      expect(feedRes.text).not.toContain(`UID:task-${headTask.id}@hlopushka`);

      // Невалидный токен → 404 CALENDAR_TOKEN_INVALID.
      const badToken = await request(app.getHttpServer()).get('/api/calendar/not-a-valid-token.ics').expect(404);
      expect(badToken.body.code).toBe('CALENDAR_TOKEN_INVALID');

      // Перевыпуск ссылки → старая становится 404, новая работает.
      const rotated = (await member.agent.post('/api/calendar/subscription/rotate').expect(200))
        .body as CalendarSubscriptionDto;
      expect(rotated.feedUrl).not.toBe(sub.feedUrl);
      await request(app.getHttpServer()).get(tokenPath).expect(404);

      const newTokenPath = new URL(rotated.feedUrl).pathname;
      const newFeedRes = await request(app.getHttpServer()).get(newTokenPath).expect(200);
      expect(newFeedRes.text).toContain(`UID:event-${boryaEvent.id}@hlopushka`);

      // Удаляем Борю из проекта → записи ProjectEventParticipant очищаются и фид больше не содержит событий/задач проекта.
      await head.agent.delete(`/api/projects/${projectA}/members/${member.id}`).expect(204);
      const remainingParticipations = await prisma.projectEventParticipant.count({ where: { userId: member.id } });
      expect(remainingParticipations).toBe(0);

      const feedAfterRevoke = await request(app.getHttpServer()).get(newTokenPath).expect(200);
      expect(feedAfterRevoke.text).not.toContain(`UID:event-${boryaEvent.id}@hlopushka`);
      expect(feedAfterRevoke.text).not.toContain(`UID:task-${boryaTask.id}@hlopushka`);
    });
  });
});
