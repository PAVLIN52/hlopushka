import { createHash } from 'node:crypto';

import { JwtService } from '@nestjs/jwt';

import { UnauthorizedException } from '@/core/exceptions';

import type { AppConfig } from '@/config/app.config';
import { onSessionRevoked } from '@/infrastructure/realtime/board.gateway';

import { User } from '@/modules/users/entities/user.entity';
import type { UsersRepository } from '@/modules/users/users.repository';
import type { UsersService } from '@/modules/users/users.service';

import type { RefreshSessionsRepository } from './auth.repository';
import { AuthService } from './auth.service';
import { RefreshSession } from './entities/refresh-session.entity';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const CONFIG = {
  jwtAccessSecret: 'access-secret-32-chars-minimum-value',
  jwtRefreshSecret: 'refresh-secret-32-chars-minimum-value',
} as AppConfig;

describe('AuthService', () => {
  let jwt: JwtService;
  let users: { create: jest.Mock; findCredentialsByEmail: jest.Mock };
  let usersService: { getById: jest.Mock };
  let sessions: {
    create: jest.Mock;
    rotateRefreshSession: jest.Mock;
    revokeSessionLocked: jest.Mock;
  };
  let service: AuthService;
  let revokedListener: jest.Mock;
  let unsubscribe: () => void;

  const user = new User(USER_ID, 'Аня', 'anya@example.test', new Date());

  beforeEach(() => {
    jwt = new JwtService();
    users = { create: jest.fn(), findCredentialsByEmail: jest.fn() };
    usersService = { getById: jest.fn().mockResolvedValue(user) };
    sessions = {
      create: jest.fn(),
      rotateRefreshSession: jest.fn(),
      revokeSessionLocked: jest.fn().mockResolvedValue(undefined),
    };
    service = new AuthService(
      users as unknown as UsersRepository,
      usersService as unknown as UsersService,
      sessions as unknown as RefreshSessionsRepository,
      jwt,
      CONFIG,
    );
    revokedListener = jest.fn();
    unsubscribe = onSessionRevoked(revokedListener);
  });

  afterEach(() => {
    unsubscribe();
    jest.restoreAllMocks();
  });

  async function signRefreshToken(sub = USER_ID, sid = SESSION_ID): Promise<string> {
    return jwt.signAsync(
      { sub, sid, typ: 'refresh' },
      { secret: CONFIG.jwtRefreshSecret, expiresIn: 3600 },
    );
  }

  it('atomically rotates refresh session via rotateRefreshSession', async () => {
    const oldToken = await signRefreshToken();
    const expectedOldHash = createHash('sha256').update(oldToken).digest('hex');

    sessions.rotateRefreshSession.mockImplementation(async ({ nextSession }) => ({
      status: 'rotated',
      session: new RefreshSession(
        nextSession.id,
        nextSession.userId,
        nextSession.tokenHash,
        nextSession.expiresAt,
        null,
      ),
    }));

    const result = await service.refresh(oldToken);

    expect(result.user).toBe(user);
    expect(result.tokens.accessToken).toBeTruthy();
    expect(result.tokens.refreshToken).not.toBe(oldToken);
    expect(sessions.rotateRefreshSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: SESSION_ID,
        userId: USER_ID,
        presentedTokenHash: expectedOldHash,
        nextSession: expect.objectContaining({
          userId: USER_ID,
          tokenHash: createHash('sha256').update(result.tokens.refreshToken).digest('hex'),
        }),
      }),
    );
    expect(revokedListener).not.toHaveBeenCalled();
  });

  it('notifies realtime gateway to disconnect sockets when refresh token reuse is detected', async () => {
    const oldToken = await signRefreshToken();
    sessions.rotateRefreshSession.mockResolvedValue({ status: 'reused', userId: USER_ID });

    await expect(service.refresh(oldToken)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(revokedListener).toHaveBeenCalledWith(USER_ID);
  });

  it('throws UnauthorizedException without disconnecting sockets on non-reuse invalid session', async () => {
    const oldToken = await signRefreshToken();
    sessions.rotateRefreshSession.mockResolvedValue({ status: 'invalid' });

    await expect(service.refresh(oldToken)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(revokedListener).not.toHaveBeenCalled();
  });

  it('revokes session under lock and disconnects realtime sockets on logout', async () => {
    const token = await signRefreshToken();

    await service.logout(token);

    expect(sessions.revokeSessionLocked).toHaveBeenCalledWith(USER_ID, SESSION_ID);
    expect(revokedListener).toHaveBeenCalledWith(USER_ID);
  });

  it('ignores invalid token on logout without disconnecting sockets', async () => {
    await service.logout('invalid-token');

    expect(sessions.revokeSessionLocked).not.toHaveBeenCalled();
    expect(revokedListener).not.toHaveBeenCalled();
  });
});
