import { AddressInfo } from 'node:net';

import { INestApplication } from '@nestjs/common';
import { io, Socket } from 'socket.io-client';

import { BoardEvent, StudioRole, TaskType } from '@hlopushka/shared';

import { loadConfig } from '../src/config/app.config';
import { BoardEventBus } from '../src/core/patterns/observer';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { ProjectsService } from '../src/modules/projects/projects.service';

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

const denied = { ok: false, code: 'PROJECT_ACCESS_DENIED' };
const allowed = { ok: true };

function signal() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

describe('Realtime-доска (FR-021, FR-023)', () => {
  let app: INestApplication;
  let url: string;
  let head: TestUser;
  let member: TestUser;
  let studioId: string;
  let projectId: string;
  const sockets = new Set<Socket>();

  beforeAll(async () => {
    app = await createTestApp();
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    url = `http://127.0.0.1:${port}/board`;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase(app);
    head = await signUp(app, 'Head');
    member = await signUp(app, 'Member');
    studioId = await createStudio(head);
    projectId = await createProject(head, studioId);
  });

  afterEach(() => {
    for (const socket of sockets) socket.disconnect();
    sockets.clear();
    jest.restoreAllMocks();
  });

  async function accessCookie(user: TestUser): Promise<string> {
    const response = await user.agent
      .post('/api/auth/login')
      .send({ email: user.email, password: 'secret123' })
      .expect(200);
    const cookies = response.headers['set-cookie'] as unknown as string[];
    const [cookie] = cookies.find((value) => value.startsWith('access_token='))?.split(';') ?? [];
    if (!cookie) throw new Error('В ответе отсутствует access_token');
    return cookie;
  }

  function openSocket(cookie?: string, origin = loadConfig().frontendOrigin): Socket {
    const socket = io(url, {
      forceNew: true,
      reconnection: false,
      timeout: 1_500,
      transports: ['websocket'],
      extraHeaders: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}) },
    });
    sockets.add(socket);
    return socket;
  }

  async function openTab(cookie: string): Promise<Socket> {
    const socket = openSocket(cookie);
    await new Promise<void>((resolve, reject) => {
      socket.once('connect_error', reject);
      socket.once('connect', resolve);
    });
    return socket;
  }

  function join(socket: Socket, id = projectId): Promise<unknown> {
    return socket.timeout(1_500).emitWithAck('board:join', { projectId: id });
  }

  function leave(socket: Socket, id = projectId): Promise<unknown> {
    return socket.timeout(1_500).emitWithAck('board:leave', { projectId: id });
  }

  function onceEvent(socket: Socket, type: BoardEvent['type']): Promise<BoardEvent> {
    return new Promise((resolve) => {
      socket.once(type, resolve);
    });
  }

  async function createTask(title = 'Съёмка'): Promise<{ id: string }> {
    const response = await head.agent
      .post(`/api/projects/${projectId}/tasks`)
      .send({ title, type: TaskType.SHOOTING })
      .expect(201);
    return response.body.task;
  }

  it('требует access cookie и доверенный Origin, проверяет доступ при входе в комнату', async () => {
    const cookie = await accessCookie(head);
    const noCookie = openSocket();
    const forged = openSocket('access_token=invalid');
    const unknownOrigin = openSocket(cookie, 'https://other.example');
    const failures = await Promise.all(
      [noCookie, forged, unknownOrigin].map(
        (socket) =>
          new Promise<Error>((resolve) => {
            socket.once('connect_error', resolve);
          }),
      ),
    );
    expect(failures[0]).toBeInstanceOf(Error);
    expect(failures[1]).toBeInstanceOf(Error);
    expect(noCookie.connected).toBe(false);
    expect(forged.connected).toBe(false);
    expect(unknownOrigin.connected).toBe(false);

    const outsider = await openTab(await accessCookie(member));
    expect(await join(outsider)).toEqual(denied);
    expect(await join(outsider, 'invalid')).toEqual(denied);
    expect(await leave(outsider)).toEqual(allowed);
  });

  it('рассылает сохранённую задачу подписчикам проекта, включая создателя', async () => {
    await addToStudio(head, studioId, member);
    await connect(head, projectId, member);
    const otherProject = await createProject(head, studioId, { title: 'Другой проект' });
    const headCookie = await accessCookie(head);
    const [creator, subscriber, other] = await Promise.all([
      openTab(headCookie),
      openTab(await accessCookie(member)),
      openTab(headCookie),
    ]);
    expect(await join(creator, projectId.toUpperCase())).toEqual(allowed);
    expect(await join(subscriber)).toEqual(allowed);
    expect(await join(other, otherProject)).toEqual(allowed);
    const otherTask = jest.fn();
    other.on('task.created', otherTask);
    const delivered = [creator, subscriber].map((socket) => onceEvent(socket, 'task.created'));

    const task = await createTask();
    const events = await Promise.all(delivered);
    expect(events).toHaveLength(2);
    for (const event of events) {
      expect(event).toMatchObject({
        type: 'task.created',
        projectId,
        actorId: head.id,
        payload: task,
      });
    }
    expect(await app.get(PrismaService).task.findUnique({ where: { id: task.id } })).not.toBeNull();

    // Ack идёт в той же последовательности пакетов, что и возможное событие.
    expect(await leave(other, otherProject)).toEqual(allowed);
    expect(otherTask).not.toHaveBeenCalled();
    const leftTask = jest.fn();
    subscriber.on('task.created', leftTask);
    expect(await leave(subscriber)).toEqual(allowed);
    await createTask('После выхода');
    expect(await leave(subscriber)).toEqual(allowed);
    expect(leftTask).not.toHaveBeenCalled();
  });

  it('отключает обе вкладки сотрудника от проекта после удаления', async () => {
    await addToStudio(head, studioId, member);
    await connect(head, projectId, member);
    const cookie = await accessCookie(member);
    const tabs = await Promise.all([openTab(cookie), openTab(cookie)]);
    expect(await Promise.all(tabs.map((socket) => join(socket)))).toEqual([allowed, allowed]);
    const removal = tabs.map((socket) => onceEvent(socket, 'member.removed'));
    const leakedTask = jest.fn();
    for (const socket of tabs) socket.on('task.created', leakedTask);

    await head.agent
      .delete(`/api/projects/${projectId}/members/${member.id.toUpperCase()}`)
      .expect(204);
    for (const event of await Promise.all(removal)) {
      expect(event).toMatchObject({
        projectId,
        type: 'member.removed',
        payload: { userId: member.id },
      });
    }
    await createTask();
    expect(await Promise.all(tabs.map((socket) => join(socket)))).toEqual([denied, denied]);
    expect(leakedTask).not.toHaveBeenCalled();
  });

  it('оставляет руководителя после отключения от проекта и исключает после понижения', async () => {
    await addToStudio(head, studioId, member, StudioRole.HEAD);
    await connect(head, projectId, member);
    const cookie = await accessCookie(member);
    const tab = await openTab(cookie);
    expect(await join(tab)).toEqual(allowed);

    const retained = onceEvent(tab, 'access.changed');
    await head.agent.delete(`/api/projects/${projectId}/members/${member.id}`).expect(204);
    expect(await retained).toMatchObject({ projectId, payload: { userId: member.id } });
    const visible = onceEvent(tab, 'task.created');
    expect(await createTask()).toMatchObject({
      id: ((await visible) as BoardEvent<{ id: string }>).payload.id,
    });

    const removed = onceEvent(tab, 'member.removed');
    const leakedTask = jest.fn();
    tab.on('task.created', leakedTask);
    await head.agent
      .patch(`/api/studios/${studioId}/members/${member.id}`)
      .send({ role: StudioRole.MEMBER })
      .expect(200);
    expect(await removed).toMatchObject({ projectId, payload: { userId: member.id } });
    await createTask('После понижения');
    expect(await join(tab)).toEqual(denied);
    expect(leakedTask).not.toHaveBeenCalled();
  });

  it('отклоняет вход, если проверка членства пересеклась с удалением из студии', async () => {
    await addToStudio(head, studioId, member, StudioRole.HEAD);
    const tab = await openTab(await accessCookie(member));
    const service = app.get(ProjectsService);
    const resolveMembership = service.resolveMembership.bind(service);
    const membershipRead = signal();
    const finishJoin = signal();
    jest.spyOn(service, 'resolveMembership').mockImplementationOnce(async (id, userId) => {
      const membership = await resolveMembership(id, userId);
      membershipRead.release();
      await finishJoin.promise;
      return membership;
    });
    const committed = signal();
    const events = app.get(BoardEventBus);
    const observer = {
      update(event: BoardEvent) {
        if (event.type === 'member.removed' && event.projectId === projectId) committed.release();
      },
    };
    events.subscribe(observer);
    const leakedTask = jest.fn();
    tab.on('task.created', leakedTask);
    const joining = join(tab);
    let removing: Promise<unknown> | undefined;
    try {
      await membershipRead.promise;
      removing = head.agent
        .delete(`/api/studios/${studioId}/members/${member.id}`)
        .expect(204)
        .then((response) => response);
      await committed.promise;
    } finally {
      finishJoin.release();
      events.unsubscribe(observer);
    }

    expect(await joining).toEqual(denied);
    await removing;
    await createTask();
    expect(await join(tab)).toEqual(denied);
    expect(leakedTask).not.toHaveBeenCalled();
  });
});
