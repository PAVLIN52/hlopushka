import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';

import { INestApplication } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { sign } from 'jsonwebtoken';

import { BoardIoAdapter, BoardIoAdapterLimits } from './board-io.adapter';

const ORIGIN = 'http://localhost:5173';
const SECRET = 'test-access-secret-32-chars-minimum';
const USER_ID = '11111111-1111-4111-8111-111111111111';

type AllowRequestFn = (
  request: IncomingMessage,
  callback: (error: string | null, allowed: boolean) => void,
) => void;

function makeRequest(opts: {
  origin?: string;
  cookie?: string;
  remoteAddress?: string;
  xff?: string;
} = {}): IncomingMessage {
  const headers: Record<string, string> = {};
  if (opts.origin !== undefined) headers.origin = opts.origin;
  if (opts.cookie !== undefined) headers.cookie = opts.cookie;
  if (opts.xff !== undefined) headers['x-forwarded-for'] = opts.xff;
  return {
    headers,
    socket: { remoteAddress: opts.remoteAddress ?? '127.0.0.1' },
  } as unknown as IncomingMessage;
}

function makeAccessCookie(
  payload: Record<string, unknown> = { sub: USER_ID, typ: 'access' },
  expiresIn: number | string = '15m',
  secret = SECRET,
): string {
  const token = sign(payload, secret, { algorithm: 'HS256', expiresIn: expiresIn as never });
  return `access_token=${token}`;
}

function createHarness(secret?: string, limits?: BoardIoAdapterLimits) {
  const engine = new EventEmitter();
  let allowRequest!: AllowRequestFn;

  const superSpy = jest
    .spyOn(IoAdapter.prototype, 'createIOServer')
    .mockImplementation((_port, options) => {
      allowRequest = (options as { allowRequest: AllowRequestFn }).allowRequest;
      return { engine } as unknown as ReturnType<IoAdapter['createIOServer']>;
    });

  const adapter = new BoardIoAdapter({} as INestApplication, ORIGIN, secret, limits);
  adapter.createIOServer(0);

  const check = (req: IncomingMessage) =>
    new Promise<{ error: string | null; allowed: boolean }>((resolve) => {
      allowRequest(req, (error, allowed) => resolve({ error, allowed }));
    });

  return { adapter, engine, check, superSpy };
}

describe('BoardIoAdapter', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('checks Origin header before allowing handshake', async () => {
    const { check } = createHarness(SECRET);
    const cookie = makeAccessCookie();

    expect(await check(makeRequest({ origin: ORIGIN, cookie }))).toEqual({
      error: null,
      allowed: true,
    });
    expect(await check(makeRequest({ cookie }))).toEqual({ error: null, allowed: true });
    expect(await check(makeRequest({ origin: 'https://evil.example', cookie }))).toEqual({
      error: 'Forbidden',
      allowed: false,
    });
  });

  it('verifies access_token JWT cookie in allowRequest when jwtAccessSecret is set', async () => {
    const { check } = createHarness(SECRET);

    expect(await check(makeRequest({ origin: ORIGIN }))).toEqual({
      error: 'Unauthorized',
      allowed: false,
    });
    expect(await check(makeRequest({ origin: ORIGIN, cookie: 'access_token=not-a-jwt' }))).toEqual({
      error: 'Unauthorized',
      allowed: false,
    });
    expect(
      await check(
        makeRequest({
          origin: ORIGIN,
          cookie: makeAccessCookie({ sub: USER_ID, typ: 'refresh' }),
        }),
      ),
    ).toEqual({ error: 'Unauthorized', allowed: false });
    expect(
      await check(
        makeRequest({
          origin: ORIGIN,
          cookie: makeAccessCookie({ sub: 'not-a-uuid', typ: 'access' }),
        }),
      ),
    ).toEqual({ error: 'Unauthorized', allowed: false });
    expect(
      await check(
        makeRequest({
          origin: ORIGIN,
          cookie: makeAccessCookie({ sub: USER_ID, typ: 'access' }, -10),
        }),
      ),
    ).toEqual({ error: 'Unauthorized', allowed: false });
    expect(
      await check(
        makeRequest({
          origin: ORIGIN,
          cookie: `other=1; ${makeAccessCookie()}; foo=bar`,
        }),
      ),
    ).toEqual({ error: null, allowed: true });
  });

  it('enforces sliding-window per-IP handshake rate limit and bounds tracked IP map size', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const { check } = createHarness(SECRET, {
      maxHandshakesPerWindow: 2,
      handshakeWindowMs: 10_000,
      maxTrackedIps: 3,
    });
    const cookie = makeAccessCookie();

    expect(await check(makeRequest({ origin: ORIGIN, cookie, remoteAddress: '203.0.113.1' }))).toEqual({
      error: null,
      allowed: true,
    });
    expect(await check(makeRequest({ origin: ORIGIN, cookie, remoteAddress: '203.0.113.1' }))).toEqual({
      error: null,
      allowed: true,
    });
    expect(await check(makeRequest({ origin: ORIGIN, cookie, remoteAddress: '203.0.113.1' }))).toEqual({
      error: 'Too Many Requests',
      allowed: false,
    });

    // Other IPs can still connect and map evicts oldest IP cleanly without unbounded growth.
    for (const ip of ['203.0.113.2', '203.0.113.3', '203.0.113.4']) {
      expect(await check(makeRequest({ origin: ORIGIN, cookie, remoteAddress: ip }))).toEqual({
        error: null,
        allowed: true,
      });
    }

    jest.advanceTimersByTime(10_001);
    expect(await check(makeRequest({ origin: ORIGIN, cookie, remoteAddress: '203.0.113.1' }))).toEqual({
      error: null,
      allowed: true,
    });
  });

  it('enforces per-IP concurrent connection cap and decrements on socket close', async () => {
    const { check, engine } = createHarness(SECRET, {
      maxConcurrentPerIp: 2,
      maxHandshakesPerWindow: 100,
    });
    const cookie = makeAccessCookie();
    const req = makeRequest({ origin: ORIGIN, cookie, remoteAddress: '203.0.113.10' });

    const s1 = Object.assign(new EventEmitter(), { request: req, close: jest.fn() });
    const s2 = Object.assign(new EventEmitter(), { request: req, close: jest.fn() });
    const s3 = Object.assign(new EventEmitter(), { request: req, close: jest.fn() });

    expect(await check(req)).toEqual({ error: null, allowed: true });
    engine.emit('connection', s1);
    expect(await check(req)).toEqual({ error: null, allowed: true });
    engine.emit('connection', s2);

    // 3rd handshake from same IP is rejected.
    expect(await check(req)).toEqual({ error: 'Too Many Connections', allowed: false });

    // Racing engine connection above cap is immediately closed.
    engine.emit('connection', s3);
    expect(s3.close).toHaveBeenCalledWith(true);

    // Different IP is unaffected.
    expect(
      await check(makeRequest({ origin: ORIGIN, cookie, remoteAddress: '203.0.113.11' })),
    ).toEqual({ error: null, allowed: true });

    // Closing one socket frees a slot.
    s1.emit('close');
    expect(await check(req)).toEqual({ error: null, allowed: true });
  });

  it('uses rightmost x-forwarded-for entry only behind private/loopback proxy', async () => {
    const { check } = createHarness(SECRET, { maxHandshakesPerWindow: 1 });
    const cookie = makeAccessCookie();

    // Behind loopback proxy, rightmost XFF identifies client IP (cannot spoof leftmost).
    expect(
      await check(
        makeRequest({
          origin: ORIGIN,
          cookie,
          remoteAddress: '127.0.0.1',
          xff: '1.1.1.1, 198.51.100.5',
        }),
      ),
    ).toEqual({ error: null, allowed: true });
    expect(
      await check(
        makeRequest({
          origin: ORIGIN,
          cookie,
          remoteAddress: '127.0.0.1',
          xff: '2.2.2.2, 198.51.100.5',
        }),
      ),
    ).toEqual({ error: 'Too Many Requests', allowed: false });

    // Direct public peer cannot bypass rate limit via XFF header.
    expect(
      await check(
        makeRequest({
          origin: ORIGIN,
          cookie,
          remoteAddress: '198.51.100.9',
          xff: '9.9.9.1',
        }),
      ),
    ).toEqual({ error: null, allowed: true });
    expect(
      await check(
        makeRequest({
          origin: ORIGIN,
          cookie,
          remoteAddress: '198.51.100.9',
          xff: '9.9.9.2',
        }),
      ),
    ).toEqual({ error: 'Too Many Requests', allowed: false });
  });
});
