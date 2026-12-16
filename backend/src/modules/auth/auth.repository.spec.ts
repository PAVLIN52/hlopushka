import type { PrismaService } from '@/infrastructure/prisma/prisma.service';

import { RefreshSessionsRepository } from './auth.repository';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OLD_SID = '22222222-2222-4222-8222-222222222222';
const NEW_SID = '33333333-3333-4333-8333-333333333333';

function createMockPrisma() {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: USER_ID }]),
    refreshSession: {
      findUnique: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn(),
    },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    refreshSession: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      updateMany: jest.fn(),
    },
  };
  return { prisma, tx };
}

describe('RefreshSessionsRepository', () => {
  const now = new Date('2026-01-01T12:00:00.000Z');
  const future = new Date('2026-01-08T12:00:00.000Z');
  const nextSession = {
    id: NEW_SID,
    userId: USER_ID,
    tokenHash: 'new-hash-hex',
    expiresAt: future,
  };

  it('locks User row FOR UPDATE before consuming old session and creating rotated session', async () => {
    const { prisma, tx } = createMockPrisma();
    const order: string[] = [];

    tx.$queryRaw.mockImplementation(async () => {
      order.push('lock');
      return [{ id: USER_ID }];
    });
    tx.refreshSession.findUnique.mockImplementation(async () => {
      order.push('find');
      return {
        id: OLD_SID,
        userId: USER_ID,
        tokenHash: 'old-hash-hex',
        expiresAt: future,
        revokedAt: null,
      };
    });
    tx.refreshSession.updateMany.mockImplementation(async () => {
      order.push('consume');
      return { count: 1 };
    });
    tx.refreshSession.create.mockImplementation(async ({ data }) => {
      order.push('create');
      return { ...data, revokedAt: null };
    });

    const repo = new RefreshSessionsRepository(prisma as unknown as PrismaService);
    const res = await repo.rotateRefreshSession({
      sessionId: OLD_SID,
      userId: USER_ID,
      presentedTokenHash: 'old-hash-hex',
      now,
      nextSession,
    });

    expect(order).toEqual(['lock', 'find', 'consume', 'create']);
    expect(res.status).toBe('rotated');
    if (res.status === 'rotated') {
      expect(res.session.id).toBe(NEW_SID);
    }
  });

  it('revokes all active sessions inside locked tx when an already-revoked token is reused', async () => {
    const { prisma, tx } = createMockPrisma();
    tx.refreshSession.findUnique.mockResolvedValue({
      id: OLD_SID,
      userId: USER_ID,
      tokenHash: 'old-hash-hex',
      expiresAt: future,
      revokedAt: new Date('2026-01-01T11:59:00.000Z'),
    });

    const repo = new RefreshSessionsRepository(prisma as unknown as PrismaService);
    const res = await repo.rotateRefreshSession({
      sessionId: OLD_SID,
      userId: USER_ID,
      presentedTokenHash: 'old-hash-hex',
      now,
      nextSession,
    });

    expect(res).toEqual({ status: 'reused', userId: USER_ID });
    expect(tx.refreshSession.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, revokedAt: null },
      data: { revokedAt: now },
    });
    expect(tx.refreshSession.create).not.toHaveBeenCalled();
  });

  it('returns invalid without revoking all sessions when token is expired or hash mismatches active session', async () => {
    const { prisma, tx } = createMockPrisma();
    const repo = new RefreshSessionsRepository(prisma as unknown as PrismaService);

    tx.refreshSession.findUnique.mockResolvedValueOnce({
      id: OLD_SID,
      userId: USER_ID,
      tokenHash: 'old-hash-hex',
      expiresAt: new Date('2025-12-31T00:00:00.000Z'),
      revokedAt: null,
    });
    expect(
      await repo.rotateRefreshSession({
        sessionId: OLD_SID,
        userId: USER_ID,
        presentedTokenHash: 'old-hash-hex',
        now,
        nextSession,
      }),
    ).toEqual({ status: 'invalid' });

    tx.refreshSession.findUnique.mockResolvedValueOnce({
      id: OLD_SID,
      userId: USER_ID,
      tokenHash: 'old-hash-hex',
      expiresAt: future,
      revokedAt: null,
    });
    expect(
      await repo.rotateRefreshSession({
        sessionId: OLD_SID,
        userId: USER_ID,
        presentedTokenHash: 'wrong-hash-x',
        now,
        nextSession,
      }),
    ).toEqual({ status: 'invalid' });

    expect(tx.refreshSession.updateMany).not.toHaveBeenCalled();
    expect(tx.refreshSession.create).not.toHaveBeenCalled();
  });

  it('locks User row in revokeAllForUserLocked and revokeSessionLocked', async () => {
    const { prisma, tx } = createMockPrisma();
    const repo = new RefreshSessionsRepository(prisma as unknown as PrismaService);

    await repo.revokeAllForUserLocked(USER_ID, now);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.refreshSession.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, revokedAt: null },
      data: { revokedAt: now },
    });

    await repo.revokeSessionLocked(USER_ID, OLD_SID, now);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.refreshSession.updateMany).toHaveBeenCalledWith({
      where: { id: OLD_SID, userId: USER_ID, revokedAt: null },
      data: { revokedAt: now },
    });
  });
});
