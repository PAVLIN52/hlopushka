import type { IncomingMessage } from 'node:http';

import { INestApplication } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { verify } from 'jsonwebtoken';
import type { Server, ServerOptions } from 'socket.io';

import { UUID } from '@/common/guards/access.utils';

import { ACCESS_COOKIE } from '@/modules/auth/token.types';

const DEFAULT_HANDSHAKE_WINDOW_MS = 60_000;
const DEFAULT_MAX_HANDSHAKES_PER_WINDOW = 60;
const TEST_MAX_HANDSHAKES_PER_WINDOW = 1_000;
const DEFAULT_MAX_CONCURRENT_PER_IP = 20;
const DEFAULT_MAX_TRACKED_IPS = 10_000;

export interface BoardIoAdapterLimits {
  maxHandshakesPerWindow?: number;
  handshakeWindowMs?: number;
  maxConcurrentPerIp?: number;
  maxTrackedIps?: number;
}

interface RawEngineSocket {
  request?: IncomingMessage | null;
  close(discard?: boolean): void;
  once(event: 'close', listener: () => void): void;
}

export class BoardIoAdapter extends IoAdapter {
  private readonly handshakeTimestamps = new Map<string, number[]>();
  private readonly activeConnectionsByIp = new Map<string, number>();
  private readonly handshakeWindowMs: number;
  private readonly maxHandshakesPerWindow: number;
  private readonly maxConcurrentPerIp: number;
  private readonly maxTrackedIps: number;

  constructor(
    app: INestApplication,
    private readonly frontendOrigin: string,
    private readonly jwtAccessSecret?: string,
    limits?: BoardIoAdapterLimits,
  ) {
    super(app);
    this.handshakeWindowMs = limits?.handshakeWindowMs ?? DEFAULT_HANDSHAKE_WINDOW_MS;
    this.maxHandshakesPerWindow =
      limits?.maxHandshakesPerWindow ??
      (process.env.NODE_ENV === 'test'
        ? TEST_MAX_HANDSHAKES_PER_WINDOW
        : DEFAULT_MAX_HANDSHAKES_PER_WINDOW);
    this.maxConcurrentPerIp = limits?.maxConcurrentPerIp ?? DEFAULT_MAX_CONCURRENT_PER_IP;
    this.maxTrackedIps = limits?.maxTrackedIps ?? DEFAULT_MAX_TRACKED_IPS;
  }

  public override createIOServer(port: number | undefined, options?: ServerOptions) {
    const server = super.createIOServer(port, {
      ...options,
      cors: { origin: this.frontendOrigin, credentials: true },
      allowRequest: (
        request: IncomingMessage,
        callback: (error: string | null, allowed: boolean) => void,
      ) => {
        this.handleAllowRequest(request, callback);
      },
    }) as Server;

    server.engine?.on('connection', (rawSocket: RawEngineSocket) => {
      const ip = rawSocket.request ? this.extractClientIp(rawSocket.request) : 'unknown';
      const active = this.activeConnectionsByIp.get(ip) ?? 0;
      if (active >= this.maxConcurrentPerIp) {
        rawSocket.close(true);
        return;
      }
      this.activeConnectionsByIp.set(ip, active + 1);
      rawSocket.once('close', () => {
        this.decrementActiveConnection(ip);
      });
    });

    return server;
  }

  private handleAllowRequest(
    request: IncomingMessage,
    callback: (error: string | null, allowed: boolean) => void,
  ): void {
    const { origin } = request.headers;
    if (origin && origin !== this.frontendOrigin) {
      callback('Forbidden', false);
      return;
    }

    const ip = this.extractClientIp(request);
    if (!this.consumeHandshakeQuota(ip, Date.now())) {
      callback('Too Many Requests', false);
      return;
    }

    if ((this.activeConnectionsByIp.get(ip) ?? 0) >= this.maxConcurrentPerIp) {
      callback('Too Many Connections', false);
      return;
    }

    if (this.jwtAccessSecret) {
      const token = this.extractAccessToken(request.headers.cookie);
      if (!token || !this.verifyAccessToken(token, this.jwtAccessSecret)) {
        callback('Unauthorized', false);
        return;
      }
    }

    callback(null, true);
  }

  private consumeHandshakeQuota(ip: string, now: number): boolean {
    const cutoff = now - this.handshakeWindowMs;
    const existing = this.handshakeTimestamps.get(ip);

    if (!existing && this.handshakeTimestamps.size >= this.maxTrackedIps) {
      this.pruneHandshakeMap(cutoff);
    }

    const recent = existing ? existing.filter((ts) => ts > cutoff) : [];
    if (recent.length >= this.maxHandshakesPerWindow) {
      this.handshakeTimestamps.delete(ip);
      this.handshakeTimestamps.set(ip, recent);
      return false;
    }

    recent.push(now);
    this.handshakeTimestamps.delete(ip);
    this.handshakeTimestamps.set(ip, recent);
    return true;
  }

  private pruneHandshakeMap(cutoff: number): void {
    for (const [key, timestamps] of this.handshakeTimestamps) {
      const last = timestamps[timestamps.length - 1];
      if (last === undefined || last <= cutoff) {
        this.handshakeTimestamps.delete(key);
      }
    }

    while (this.handshakeTimestamps.size >= this.maxTrackedIps) {
      const oldestKey = this.handshakeTimestamps.keys().next().value;
      if (oldestKey === undefined) break;
      this.handshakeTimestamps.delete(oldestKey);
    }
  }

  private decrementActiveConnection(ip: string): void {
    const current = this.activeConnectionsByIp.get(ip);
    if (current === undefined) return;
    if (current <= 1) {
      this.activeConnectionsByIp.delete(ip);
    } else {
      this.activeConnectionsByIp.set(ip, current - 1);
    }
  }

  private extractAccessToken(cookieHeader: string | undefined): string | undefined {
    if (!cookieHeader) return undefined;
    const prefix = `${ACCESS_COOKIE}=`;
    for (const part of cookieHeader.split(';')) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) {
        const value = trimmed.slice(prefix.length).trim();
        return value.length > 0 ? value : undefined;
      }
    }
    return undefined;
  }

  private verifyAccessToken(token: string, secret: string): boolean {
    try {
      const decoded = verify(token, secret, { algorithms: ['HS256'] });
      if (!decoded || typeof decoded !== 'object') return false;
      const payload = decoded as Record<string, unknown>;
      return (
        payload.typ === 'access' &&
        typeof payload.sub === 'string' &&
        UUID.test(payload.sub)
      );
    } catch {
      return false;
    }
  }

  private extractClientIp(request: IncomingMessage): string {
    const remote = request.socket?.remoteAddress ?? 'unknown';
    const xff = request.headers['x-forwarded-for'];
    if (xff && this.isPrivateOrLoopback(remote)) {
      const raw = Array.isArray(xff) ? xff[xff.length - 1] : xff;
      if (raw) {
        const parts = raw
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean);
        const client = parts[parts.length - 1];
        if (client) return client;
      }
    }
    return remote;
  }

  private isPrivateOrLoopback(address: string): boolean {
    const normalized = address.startsWith('::ffff:') ? address.slice(7) : address;
    if (normalized === '127.0.0.1' || normalized === '::1') return true;
    if (normalized.startsWith('10.') || normalized.startsWith('192.168.')) return true;
    if (normalized.startsWith('172.')) {
      const secondOctet = Number(normalized.split('.')[1]);
      return Number.isInteger(secondOctet) && secondOctet >= 16 && secondOctet <= 31;
    }
    return normalized.startsWith('fc') || normalized.startsWith('fd');
  }
}
