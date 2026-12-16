import { Inject, OnApplicationShutdown, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Namespace, Socket } from 'socket.io';

import type { BoardEvent } from '@hlopushka/shared';

import { AccessDeniedException, ErrorCodes, NotFoundException } from '@/core/exceptions';
import { AppLogger } from '@/core/patterns/singleton';

import { UUID } from '@/common/guards/access.utils';
import {
  IProjectAccessResolver,
  PROJECT_ACCESS_RESOLVER,
} from '@/common/guards/project-access.interface';
import { APP_CONFIG, AppConfig } from '@/config/app.config';

import { ACCESS_COOKIE, AccessPayload } from '@/modules/auth/token.types';

type VerifiedAccessPayload = AccessPayload & { exp?: number };
type BoardSocketData = { userId: string; exp?: number };
type BoardSocket = Socket<object, object, object, BoardSocketData>;
type JoinResult = { ok: true } | { ok: false; code: typeof ErrorCodes.PROJECT_ACCESS_DENIED };
type SessionRevokedListener = (userId: string) => void;

const allowed = { ok: true } as const;
const denied = { ok: false, code: ErrorCodes.PROJECT_ACCESS_DENIED } as const;

const MAX_EXPIRY_TIMER_MS = 24 * 60 * 60 * 1000;
const SOCKET_EVENT_LIMIT = 30;
const SOCKET_EVENT_WINDOW_MS = 10_000;
const MAX_PROJECT_OPERATIONS = 10_000;

const sessionRevokedListeners = new Set<SessionRevokedListener>();

/** Подписывается на отзыв пользовательских сессий (logout / reuse detection). */
export function onSessionRevoked(listener: SessionRevokedListener): () => void {
  sessionRevokedListeners.add(listener);
  return () => {
    sessionRevokedListeners.delete(listener);
  };
}

/** Уведомляет активные realtime-шлюзы об отзыве сессий пользователя. */
export function notifySessionRevoked(userId: string): void {
  const normalized = userId.toLowerCase();
  for (const listener of sessionRevokedListeners) {
    listener(normalized);
  }
}

@WebSocketGateway({ namespace: '/board' })
export class BoardGateway
  implements OnGatewayInit, OnModuleInit, OnModuleDestroy, OnApplicationShutdown
{
  @WebSocketServer()
  private namespace?: Namespace;

  private readonly projectOperations = new Map<string, Promise<void>>();
  private readonly userSockets = new Map<string, Set<BoardSocket>>();
  private readonly expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly socketEventTimestamps = new Map<string, number[]>();
  private readonly inFlightJoins = new Map<string, Promise<JoinResult>>();
  private accessChangeSeq = 0;
  private unsubscribeSessionRevoked?: () => void;

  constructor(
    private readonly jwt: JwtService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PROJECT_ACCESS_RESOLVER) private readonly access: IProjectAccessResolver,
  ) {}

  public onModuleInit(): void {
    this.registerSessionRevokedListener();
  }

  public afterInit(namespace: Namespace): void {
    this.registerSessionRevokedListener();

    namespace.use(async (socket: BoardSocket, next) => {
      const { cookie, origin } = socket.handshake.headers;
      const prefix = `${ACCESS_COOKIE}=`;
      const token = cookie
        ?.split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(prefix));
      if (!token || (origin && origin !== this.config.frontendOrigin)) {
        next(new Error('unauthorized'));
        return;
      }

      try {
        const payload = await this.jwt.verifyAsync<VerifiedAccessPayload>(
          token.slice(prefix.length),
          {
            secret: this.config.jwtAccessSecret,
            algorithms: ['HS256'],
          },
        );
        if (
          payload.typ !== 'access' ||
          typeof payload.sub !== 'string' ||
          !UUID.test(payload.sub) ||
          typeof payload.exp !== 'number' ||
          !Number.isFinite(payload.exp) ||
          Date.now() >= payload.exp * 1000
        ) {
          next(new Error('unauthorized'));
          return;
        }
        socket.data.userId = payload.sub.toLowerCase();
        socket.data.exp = payload.exp;
      } catch {
        next(new Error('unauthorized'));
        return;
      }

      next();
    });

    namespace.on('connection', (socket: BoardSocket) => {
      const { userId, exp } = socket.data;
      if (!userId || (typeof exp === 'number' && Date.now() >= exp * 1000)) {
        socket.disconnect(true);
        return;
      }

      let active = this.userSockets.get(userId);
      if (!active) {
        active = new Set();
        this.userSockets.set(userId, active);
      }
      active.add(socket);

      if (typeof exp === 'number') {
        const delayMs = Math.max(0, Math.min(exp * 1000 - Date.now(), MAX_EXPIRY_TIMER_MS));
        const timer = setTimeout(() => {
          this.expiryTimers.delete(socket.id);
          if (socket.connected) {
            socket.disconnect(true);
          }
        }, delayMs);
        timer.unref?.();
        this.expiryTimers.set(socket.id, timer);
      }

      socket.once('disconnect', () => {
        const timer = this.expiryTimers.get(socket.id);
        if (timer) {
          clearTimeout(timer);
          this.expiryTimers.delete(socket.id);
        }
        const sockets = this.userSockets.get(userId);
        if (sockets) {
          sockets.delete(socket);
          if (sockets.size === 0) {
            this.userSockets.delete(userId);
          }
        }
        this.socketEventTimestamps.delete(socket.id);
      });
    });
  }

  /** Принудительно отключает все активные `/board`-соединения пользователя. */
  public disconnectUser(userId: string): void {
    const sockets = this.userSockets.get(userId.toLowerCase());
    if (!sockets) return;
    for (const socket of [...sockets]) {
      socket.disconnect(true);
    }
  }

  @SubscribeMessage('board:join')
  public async join(
    @ConnectedSocket() socket: BoardSocket,
    @MessageBody() body: unknown,
  ): Promise<JoinResult> {
    if (!socket.connected) return denied;
    if (this.disconnectIfExpired(socket)) return denied;
    if (!this.allowSocketEvent(socket.id)) return denied;

    const projectId = this.readProjectId(body);
    if (!projectId) return denied;

    const inFlightKey = `${socket.id}:${projectId}`;
    const existing = this.inFlightJoins.get(inFlightKey);
    if (existing) return existing;

    const joinPromise = this.performJoin(socket, projectId).finally(() => {
      if (this.inFlightJoins.get(inFlightKey) === joinPromise) {
        this.inFlightJoins.delete(inFlightKey);
      }
    });
    this.inFlightJoins.set(inFlightKey, joinPromise);
    return joinPromise;
  }

  @SubscribeMessage('board:leave')
  public async leave(
    @ConnectedSocket() socket: BoardSocket,
    @MessageBody() body: unknown,
  ): Promise<{ ok: true }> {
    if (!socket.connected) return allowed;
    if (this.disconnectIfExpired(socket)) return allowed;
    if (!this.allowSocketEvent(socket.id)) return allowed;

    const projectId = this.readProjectId(body);
    if (!projectId) return allowed;

    const room = this.projectRoom(projectId);
    const inFlightKey = `${socket.id}:${projectId}`;
    if (socket.rooms && !socket.rooms.has(room) && !this.inFlightJoins.has(inFlightKey)) {
      return allowed;
    }

    await this.inProjectOrder(projectId, async () => {
      await socket.leave(room);
    });
    return allowed;
  }

  public publish(event: BoardEvent): Promise<void> {
    const projectId = event.projectId.toLowerCase();
    const changesAccess = event.type === 'member.removed' || event.type === 'access.changed';
    const userId = changesAccess
      ? (event.payload as { userId: string }).userId.toLowerCase()
      : undefined;
    if (changesAccess) {
      this.accessChangeSeq += 1;
    }

    return this.inProjectOrder(projectId, async () => {
      const namespace = this.namespace;
      if (!namespace) return;
      const room = this.projectRoom(projectId);

      if (!userId) {
        namespace.to(room).emit(event.type, event);
        return;
      }

      const affected = [...(namespace.adapter.rooms.get(room) ?? [])]
        .map((id) => namespace.sockets.get(id))
        .filter((socket) => socket?.data.userId === userId);
      if (affected.length === 0) {
        namespace.to(room).emit(event.type, event);
        return;
      }

      const retainsAccess = await this.canReadProject(projectId, userId);
      const eventForUser: BoardEvent = {
        ...event,
        type: retainsAccess ? 'access.changed' : 'member.removed',
      };
      const affectedIds: string[] = [];
      for (const socket of affected) {
        if (!socket?.connected) continue;
        affectedIds.push(socket.id);
        if (!retainsAccess) await socket.leave(room);
        socket.emit(eventForUser.type, eventForUser);
      }
      namespace.to(room).except(affectedIds).emit(event.type, event);
    });
  }

  public onModuleDestroy(): void {
    this.cleanupResources();
  }

  public onApplicationShutdown(): void {
    this.cleanupResources();
    this.namespace?.disconnectSockets(true);
    this.namespace = undefined;
  }

  private async performJoin(socket: BoardSocket, projectId: string): Promise<JoinResult> {
    const userId = socket.data.userId;
    const seqBefore = this.accessChangeSeq;
    let hasAccess = await this.canReadProject(projectId, userId);
    if (!hasAccess || !socket.connected || this.disconnectIfExpired(socket)) {
      return denied;
    }

    if (
      !this.projectOperations.has(projectId) &&
      this.projectOperations.size >= MAX_PROJECT_OPERATIONS
    ) {
      return denied;
    }

    return this.inProjectOrder(projectId, async () => {
      if (!socket.connected || this.disconnectIfExpired(socket)) return denied;

      let lastCheckedSeq = seqBefore;
      while (this.accessChangeSeq !== lastCheckedSeq && socket.connected) {
        lastCheckedSeq = this.accessChangeSeq;
        hasAccess = await this.canReadProject(projectId, userId);
        if (!hasAccess) return denied;
      }

      if (!hasAccess || !socket.connected || this.disconnectIfExpired(socket)) return denied;
      await socket.join(this.projectRoom(projectId));
      return allowed;
    });
  }

  private registerSessionRevokedListener(): void {
    if (this.unsubscribeSessionRevoked) return;
    this.unsubscribeSessionRevoked = onSessionRevoked((userId) => {
      this.disconnectUser(userId);
    });
  }

  private cleanupResources(): void {
    this.unsubscribeSessionRevoked?.();
    this.unsubscribeSessionRevoked = undefined;
    for (const timer of this.expiryTimers.values()) {
      clearTimeout(timer);
    }
    this.expiryTimers.clear();
    this.userSockets.clear();
    this.socketEventTimestamps.clear();
    this.inFlightJoins.clear();
  }

  private disconnectIfExpired(socket: BoardSocket): boolean {
    if (typeof socket.data.exp === 'number' && Date.now() >= socket.data.exp * 1000) {
      socket.disconnect(true);
      return true;
    }
    return false;
  }

  private allowSocketEvent(socketId: string): boolean {
    const now = Date.now();
    const cutoff = now - SOCKET_EVENT_WINDOW_MS;
    const existing = this.socketEventTimestamps.get(socketId);
    const recent = existing ? existing.filter((ts) => ts > cutoff) : [];
    if (recent.length >= SOCKET_EVENT_LIMIT) {
      this.socketEventTimestamps.set(socketId, recent);
      return false;
    }
    recent.push(now);
    this.socketEventTimestamps.set(socketId, recent);
    return true;
  }

  private async canReadProject(projectId: string, userId: string): Promise<boolean> {
    try {
      await this.access.resolveMembership(projectId, userId);
      return true;
    } catch (error) {
      if (!(error instanceof AccessDeniedException || error instanceof NotFoundException)) {
        AppLogger.getInstance().error(
          `Не удалось проверить доступ к проекту ${projectId}: ${String(error)}`,
          BoardGateway.name,
        );
      }
      return false;
    }
  }

  private readProjectId(body: unknown): string | undefined {
    if (!body || typeof body !== 'object' || !('projectId' in body)) return undefined;
    const { projectId } = body;
    if (typeof projectId === 'string' && UUID.test(projectId)) return projectId.toLowerCase();
  }

  private projectRoom(projectId: string): string {
    return `project:${projectId}`;
  }

  // Доступ, комнаты и рассылка меняются последовательно в пределах проекта.
  private async inProjectOrder<T>(projectId: string, operation: () => Promise<T>): Promise<T> {
    if (
      !this.projectOperations.has(projectId) &&
      this.projectOperations.size >= MAX_PROJECT_OPERATIONS
    ) {
      return operation();
    }

    const result = (this.projectOperations.get(projectId) ?? Promise.resolve()).then(operation);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.projectOperations.set(projectId, tail);

    try {
      return await result;
    } finally {
      if (this.projectOperations.get(projectId) === tail) this.projectOperations.delete(projectId);
    }
  }
}
