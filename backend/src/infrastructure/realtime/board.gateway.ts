import { Inject, OnApplicationShutdown } from '@nestjs/common';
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

type BoardSocket = Socket<object, object, object, { userId: string }>;
type JoinResult = { ok: true } | { ok: false; code: typeof ErrorCodes.PROJECT_ACCESS_DENIED };

const allowed = { ok: true } as const;
const denied = { ok: false, code: ErrorCodes.PROJECT_ACCESS_DENIED } as const;

@WebSocketGateway({ namespace: '/board' })
export class BoardGateway implements OnGatewayInit, OnApplicationShutdown {
  @WebSocketServer()
  private namespace?: Namespace;

  private readonly projectOperations = new Map<string, Promise<void>>();
  private readonly pendingJoins = new Map<string, { userId: string; accessChanged: boolean }>();

  constructor(
    private readonly jwt: JwtService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PROJECT_ACCESS_RESOLVER) private readonly access: IProjectAccessResolver,
  ) {}

  public afterInit(namespace: Namespace): void {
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
        const payload = await this.jwt.verifyAsync<AccessPayload>(token.slice(prefix.length), {
          secret: this.config.jwtAccessSecret,
        });
        if (
          payload.typ !== 'access' ||
          typeof payload.sub !== 'string' ||
          !UUID.test(payload.sub)
        ) {
          next(new Error('unauthorized'));
          return;
        }
        socket.data.userId = payload.sub.toLowerCase();
      } catch {
        next(new Error('unauthorized'));
        return;
      }

      next();
    });
  }

  @SubscribeMessage('board:join')
  public async join(
    @ConnectedSocket() socket: BoardSocket,
    @MessageBody() body: unknown,
  ): Promise<JoinResult> {
    const projectId = this.readProjectId(body);
    if (!projectId) return denied;

    return this.inProjectOrder(projectId, async () => {
      const join = { userId: socket.data.userId, accessChanged: false };
      this.pendingJoins.set(projectId, join);
      try {
        let hasAccess: boolean;
        do {
          join.accessChanged = false;
          hasAccess = await this.canReadProject(projectId, join.userId);
        } while (join.accessChanged && socket.connected);

        if (!hasAccess || !socket.connected) return denied;
        await socket.join(this.projectRoom(projectId));
        return allowed;
      } finally {
        this.pendingJoins.delete(projectId);
      }
    });
  }

  @SubscribeMessage('board:leave')
  public async leave(
    @ConnectedSocket() socket: BoardSocket,
    @MessageBody() body: unknown,
  ): Promise<{ ok: true }> {
    const projectId = this.readProjectId(body);
    if (projectId) {
      await this.inProjectOrder(projectId, async () => {
        await socket.leave(this.projectRoom(projectId));
      });
    }
    return allowed;
  }

  public publish(event: BoardEvent): Promise<void> {
    const projectId = event.projectId.toLowerCase();
    const changesAccess = event.type === 'member.removed' || event.type === 'access.changed';
    const userId = changesAccess
      ? (event.payload as { userId: string }).userId.toLowerCase()
      : undefined;
    const pendingJoin = this.pendingJoins.get(projectId);
    if (pendingJoin && pendingJoin.userId === userId) pendingJoin.accessChanged = true;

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

  public onApplicationShutdown(): void {
    this.namespace?.disconnectSockets(true);
    this.namespace = undefined;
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
