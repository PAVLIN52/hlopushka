import { timingSafeEqual } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { RefreshSession as SessionRow } from '@prisma/client';

import { IRepository } from '@/core/collections';
import { ErrorCodes, NotFoundException } from '@/core/exceptions';

import { PrismaService } from '@/infrastructure/prisma/prisma.service';

import { RefreshSession } from './entities/refresh-session.entity';

/** Данные новой сессии (data-model.md → `RefreshSession.tokenHash`, `RefreshSession.expiresAt`). */
export interface CreateSessionData {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
}

/** Изменение сессии — только отзыв (`RefreshSession.revokedAt`). */
export interface UpdateSessionData {
  revokedAt: Date;
}

/** Параметры атомарной ротации refresh-сессии под блокировкой строки пользователя. */
export interface RotateRefreshSessionParams {
  sessionId: string;
  userId: string;
  presentedTokenHash: string;
  now: Date;
  nextSession: CreateSessionData;
}

/** Результат атомарной ротации refresh-сессии. */
export type RotateRefreshSessionResult =
  | { status: 'rotated'; session: RefreshSession }
  | { status: 'reused'; userId: string }
  | { status: 'invalid' };

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Хранилище refresh-сессий. */
@Injectable()
export class RefreshSessionsRepository
  implements IRepository<RefreshSession, CreateSessionData, UpdateSessionData>
{
  constructor(private readonly prisma: PrismaService) {}

  public async findById(id: string): Promise<RefreshSession | null> {
    const row = await this.prisma.refreshSession.findUnique({ where: { id } });
    return row ? this.toEntity(row) : null;
  }

  public async create(data: CreateSessionData): Promise<RefreshSession> {
    return this.toEntity(await this.prisma.refreshSession.create({ data }));
  }

  public async update(id: string, data: UpdateSessionData): Promise<RefreshSession> {
    const row = await this.prisma.refreshSession.update({ where: { id }, data }).catch(() => null);
    if (!row) throw new NotFoundException('Сессия не найдена', id, ErrorCodes.AUTH_REQUIRED);
    return this.toEntity(row);
  }

  public async delete(id: string): Promise<void> {
    await this.prisma.refreshSession.delete({ where: { id } }).catch(() => undefined);
  }

  /** Атомарно помечает активную сессию как использованную и возвращает `true`, если отзыв выполнился. */
  public async consumeActive(id: string, now: Date): Promise<boolean> {
    const { count } = await this.prisma.refreshSession.updateMany({
      where: { id, revokedAt: null, expiresAt: { gt: now } },
      data: { revokedAt: now },
    });
    return count === 1;
  }

  /** Отзывает все активные сессии пользователя (при подозрении на кражу токена). */
  public async revokeAllForUser(userId: string): Promise<void> {
    await this.prisma.refreshSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /**
   * Атомарно ротирует refresh-сессию под row-level блокировкой `"User" FOR UPDATE`:
   * исключает гонку между отзывом всех сессий при повторном использовании токена
   * и созданием новой сессии параллельным запросом refresh.
   */
  public async rotateRefreshSession(
    params: RotateRefreshSessionParams,
  ): Promise<RotateRefreshSessionResult> {
    return this.prisma.$transaction(async (tx) => {
      const lockedUsers = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "User" WHERE id = ${params.userId}::uuid FOR UPDATE
      `;
      if (lockedUsers.length === 0) {
        return { status: 'invalid' };
      }

      const row = await tx.refreshSession.findUnique({ where: { id: params.sessionId } });
      if (!row || row.userId !== params.userId) {
        return { status: 'invalid' };
      }

      if (!sameHash(row.tokenHash, params.presentedTokenHash)) {
        if (row.revokedAt !== null) {
          await tx.refreshSession.updateMany({
            where: { userId: params.userId, revokedAt: null },
            data: { revokedAt: params.now },
          });
          return { status: 'reused', userId: params.userId };
        }
        return { status: 'invalid' };
      }

      if (row.revokedAt !== null) {
        await tx.refreshSession.updateMany({
          where: { userId: params.userId, revokedAt: null },
          data: { revokedAt: params.now },
        });
        return { status: 'reused', userId: params.userId };
      }

      if (row.expiresAt <= params.now) {
        return { status: 'invalid' };
      }

      const { count } = await tx.refreshSession.updateMany({
        where: { id: params.sessionId, revokedAt: null, expiresAt: { gt: params.now } },
        data: { revokedAt: params.now },
      });
      if (count !== 1) {
        await tx.refreshSession.updateMany({
          where: { userId: params.userId, revokedAt: null },
          data: { revokedAt: params.now },
        });
        return { status: 'reused', userId: params.userId };
      }

      const created = await tx.refreshSession.create({ data: params.nextSession });
      return { status: 'rotated', session: this.toEntity(created) };
    });
  }

  /** Отзывает все активные сессии пользователя под блокировкой строки `"User" FOR UPDATE`. */
  public async revokeAllForUserLocked(userId: string, now: Date = new Date()): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId}::uuid FOR UPDATE`;
      await tx.refreshSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });
    });
  }

  /** Отзывает конкретную сессию пользователя под блокировкой строки `"User" FOR UPDATE`. */
  public async revokeSessionLocked(
    userId: string,
    sessionId: string,
    now: Date = new Date(),
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId}::uuid FOR UPDATE`;
      await tx.refreshSession.updateMany({
        where: { id: sessionId, userId, revokedAt: null },
        data: { revokedAt: now },
      });
    });
  }

  private toEntity(row: SessionRow): RefreshSession {
    return new RefreshSession(row.id, row.userId, row.tokenHash, row.expiresAt, row.revokedAt);
  }
}
