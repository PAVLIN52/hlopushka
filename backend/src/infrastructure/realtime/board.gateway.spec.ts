import { EventEmitter } from 'node:events';

import { JwtService } from '@nestjs/jwt';
import type { Namespace, Socket } from 'socket.io';

import { AccessDeniedException, ErrorCodes } from '@/core/exceptions';

import type { IProjectAccessResolver } from '@/common/guards/project-access.interface';
import type { AppConfig } from '@/config/app.config';

import { BoardGateway, notifySessionRevoked } from './board.gateway';

const ORIGIN = 'http://localhost:5173';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_PROJECT_ID = '33333333-3333-4333-8333-333333333333';

interface MockBoardSocket extends EventEmitter {
  id: string;
  connected: boolean;
  data: { userId: string; exp?: number };
  handshake: { headers: Record<string, string | undefined> };
  rooms: Set<string>;
  join: jest.Mock<Promise<void>, [string]>;
  leave: jest.Mock<Promise<void>, [string]>;
  disconnect: jest.Mock<void, [boolean?]>;
  emit: jest.Mock;
}

function createMockSocket(overrides: Partial<{
  id: string;
  connected: boolean;
  userId: string;
  exp: number | undefined;
  cookie: string;
  origin: string;
}> = {}): MockBoardSocket {
  const emitter = new EventEmitter();
  const rooms = new Set<string>([overrides.id ?? 'sock-1']);
  const mock = Object.assign(emitter, {
    id: overrides.id ?? 'sock-1',
    connected: overrides.connected ?? true,
    data: {
      userId: overrides.userId ?? USER_ID,
      exp: 'exp' in overrides ? overrides.exp : Math.floor(Date.now() / 1000) + 900,
    },
    handshake: {
      headers: {
        cookie: overrides.cookie ?? 'access_token=valid-jwt',
        origin: overrides.origin ?? ORIGIN,
      },
    },
    rooms,
    join: jest.fn(async (room: string) => {
      rooms.add(room);
    }),
    leave: jest.fn(async (room: string) => {
      rooms.delete(room);
    }),
    disconnect: jest.fn((_close?: boolean) => {
      if (!mock.connected) return;
      mock.connected = false;
      EventEmitter.prototype.emit.call(mock, 'disconnect');
    }),
  }) as unknown as MockBoardSocket;

  return mock;
}

function createMockNamespace() {
  const emitter = new EventEmitter();
  let middleware!: (socket: Socket, next: (err?: Error) => void) => Promise<void> | void;
  const ns = Object.assign(emitter, {
    use: jest.fn((fn: typeof middleware) => {
      middleware = fn;
    }),
    disconnectSockets: jest.fn(),
    to: jest.fn().mockReturnValue({
      emit: jest.fn(),
      except: jest.fn().mockReturnValue({ emit: jest.fn() }),
    }),
    adapter: { rooms: new Map<string, Set<string>>() },
    sockets: new Map<string, Socket>(),
  });
  return {
    ns: ns as unknown as Namespace & EventEmitter,
    runMiddleware: (socket: MockBoardSocket) =>
      new Promise<Error | undefined>((resolve) => {
        void middleware(socket as unknown as Socket, (err) => resolve(err));
      }),
  };
}

describe('BoardGateway', () => {
  let jwt: { verifyAsync: jest.Mock };
  let access: { resolveMembership: jest.Mock };
  let gateway: BoardGateway;
  const config = {
    frontendOrigin: ORIGIN,
    jwtAccessSecret: 'test-access-secret',
  } as AppConfig;

  beforeEach(() => {
    jwt = { verifyAsync: jest.fn() };
    access = { resolveMembership: jest.fn().mockResolvedValue({}) };
    gateway = new BoardGateway(
      jwt as unknown as JwtService,
      config,
      access as unknown as IProjectAccessResolver,
    );
  });

  afterEach(() => {
    gateway.onModuleDestroy();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('stores payload.exp in socket.data and auto-disconnects when access token expires', async () => {
    jest.useFakeTimers();
    const now = new Date('2026-01-01T00:00:00.000Z').getTime();
    jest.setSystemTime(now);

    const exp = Math.floor(now / 1000) + 60;
    jwt.verifyAsync.mockResolvedValue({ sub: USER_ID, typ: 'access', exp });

    const { ns, runMiddleware } = createMockNamespace();
    gateway.afterInit(ns);

    const socket = createMockSocket({ exp: undefined });
    const err = await runMiddleware(socket);
    expect(err).toBeUndefined();
    expect(socket.data.userId).toBe(USER_ID);
    expect(socket.data.exp).toBe(exp);

    ns.emit('connection', socket);
    jest.advanceTimersByTime(59_999);
    expect(socket.disconnect).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    expect(socket.disconnect).toHaveBeenCalledWith(true);
    expect(socket.connected).toBe(false);
  });

  it('rejects expired or exp-less access tokens in middleware', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const { ns, runMiddleware } = createMockNamespace();
    gateway.afterInit(ns);

    jwt.verifyAsync.mockResolvedValueOnce({ sub: USER_ID, typ: 'access', exp: nowSec - 1 });
    expect((await runMiddleware(createMockSocket()))?.message).toBe('unauthorized');

    jwt.verifyAsync.mockResolvedValueOnce({ sub: USER_ID, typ: 'access' });
    expect((await runMiddleware(createMockSocket()))?.message).toBe('unauthorized');
  });

  it('disconnects all active user sockets on disconnectUser and notifySessionRevoked', () => {
    const { ns } = createMockNamespace();
    gateway.afterInit(ns);

    const s1 = createMockSocket({ id: 's1', userId: USER_ID });
    const s2 = createMockSocket({ id: 's2', userId: USER_ID });
    const other = createMockSocket({
      id: 's3',
      userId: '99999999-9999-4999-8999-999999999999',
    });

    ns.emit('connection', s1);
    ns.emit('connection', s2);
    ns.emit('connection', other);

    notifySessionRevoked(USER_ID.toUpperCase());

    expect(s1.disconnect).toHaveBeenCalledWith(true);
    expect(s2.disconnect).toHaveBeenCalledWith(true);
    expect(other.disconnect).not.toHaveBeenCalled();
  });

  it('rejects and disconnects expired socket in board:join without checking DB access', async () => {
    const expired = createMockSocket({ exp: Math.floor(Date.now() / 1000) - 5 });
    const res = await gateway.join(expired as unknown as never, { projectId: PROJECT_ID });

    expect(res).toEqual({ ok: false, code: ErrorCodes.PROJECT_ACCESS_DENIED });
    expect(expired.disconnect).toHaveBeenCalledWith(true);
    expect(access.resolveMembership).not.toHaveBeenCalled();
  });

  it('returns denied for disconnected socket without calling canReadProject', async () => {
    const disconnected = createMockSocket({ connected: false });
    const res = await gateway.join(disconnected as unknown as never, { projectId: PROJECT_ID });

    expect(res).toEqual({ ok: false, code: ErrorCodes.PROJECT_ACCESS_DENIED });
    expect(access.resolveMembership).not.toHaveBeenCalled();
  });

  it('does not touch inProjectOrder or projectOperations when board:join is unauthorized', async () => {
    access.resolveMembership.mockRejectedValue(
      new AccessDeniedException('denied', null, ErrorCodes.PROJECT_ACCESS_DENIED),
    );
    const inOrderSpy = jest.spyOn(
      gateway as unknown as { inProjectOrder: (...args: unknown[]) => unknown },
      'inProjectOrder',
    );
    const socket = createMockSocket();

    const res = await gateway.join(socket as unknown as never, { projectId: PROJECT_ID });

    expect(res).toEqual({ ok: false, code: ErrorCodes.PROJECT_ACCESS_DENIED });
    expect(inOrderSpy).not.toHaveBeenCalled();
    expect(
      (gateway as unknown as { projectOperations: Map<string, Promise<void>> }).projectOperations
        .size,
    ).toBe(0);
  });

  it('enforces per-socket rate limit of 30 join/leave events per 10 seconds', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const socket = createMockSocket({
      exp: Math.floor(Date.now() / 1000) + 900,
    });

    for (let i = 0; i < 30; i += 1) {
      const res = await gateway.join(socket as unknown as never, { projectId: PROJECT_ID });
      expect(res).toEqual({ ok: true });
    }
    expect(access.resolveMembership).toHaveBeenCalledTimes(30);

    // 31st event within 10s is rejected before checking membership.
    const limited = await gateway.join(socket as unknown as never, { projectId: OTHER_PROJECT_ID });
    expect(limited).toEqual({ ok: false, code: ErrorCodes.PROJECT_ACCESS_DENIED });
    expect(access.resolveMembership).toHaveBeenCalledTimes(30);

    // After 10s window expires, events are allowed again.
    jest.advanceTimersByTime(10_001);
    const afterWindow = await gateway.join(socket as unknown as never, {
      projectId: OTHER_PROJECT_ID,
    });
    expect(afterWindow).toEqual({ ok: true });
    expect(access.resolveMembership).toHaveBeenCalledTimes(31);
  });

  it('coalesces concurrent in-flight joins for the same (socket.id, projectId)', async () => {
    let release!: () => void;
    access.resolveMembership.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({});
        }),
    );

    const socket = createMockSocket();
    const p1 = gateway.join(socket as unknown as never, { projectId: PROJECT_ID });
    const p2 = gateway.join(socket as unknown as never, { projectId: PROJECT_ID });

    release();
    expect(await Promise.all([p1, p2])).toEqual([{ ok: true }, { ok: true }]);
    expect(access.resolveMembership).toHaveBeenCalledTimes(1);
    expect(socket.join).toHaveBeenCalledTimes(1);
  });

  it('re-checks access inside inProjectOrder only when access-changing event occurred mid-join', async () => {
    let releaseFirstCheck!: () => void;
    access.resolveMembership
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseFirstCheck = () => resolve({});
          }),
      )
      .mockRejectedValueOnce(
        new AccessDeniedException('removed', null, ErrorCodes.PROJECT_ACCESS_DENIED),
      );

    const socket = createMockSocket();
    const joining = gateway.join(socket as unknown as never, { projectId: PROJECT_ID });

    await gateway.publish({
      type: 'member.removed',
      projectId: PROJECT_ID,
      actorId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      occurredAt: new Date().toISOString(),
      payload: { userId: USER_ID },
    });

    releaseFirstCheck();
    expect(await joining).toEqual({ ok: false, code: ErrorCodes.PROJECT_ACCESS_DENIED });
    expect(access.resolveMembership).toHaveBeenCalledTimes(2);
    expect(socket.join).not.toHaveBeenCalled();
  });

  it('skips inProjectOrder on board:leave when socket is not in room and has no in-flight join', async () => {
    const inOrderSpy = jest.spyOn(
      gateway as unknown as { inProjectOrder: (...args: unknown[]) => unknown },
      'inProjectOrder',
    );
    const socket = createMockSocket();

    const res = await gateway.leave(socket as unknown as never, { projectId: PROJECT_ID });
    expect(res).toEqual({ ok: true });
    expect(inOrderSpy).not.toHaveBeenCalled();
    expect(socket.leave).not.toHaveBeenCalled();
  });
});
