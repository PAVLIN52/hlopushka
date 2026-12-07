import { StudioRole } from '@hlopushka/shared';

import { ErrorCodes, ValidationException } from '@/core/exceptions';

import { StudioMember } from './studio-member.entity';

const JOINED_AT = new Date('2026-11-20T10:00:00.000Z');

const member = (role: StudioRole): StudioMember => new StudioMember('studio-1', 'user-1', role, JOINED_AT);

describe('StudioMember', () => {
  describe('ensureCanStopBeingHead (FR-010)', () => {
    it('последний руководитель не может перестать им быть → LAST_HEAD', () => {
      const act = (): void => member(StudioRole.HEAD).ensureCanStopBeingHead(1);

      expect(act).toThrow(ValidationException);
      expect(act).toThrow(expect.objectContaining({ code: ErrorCodes.LAST_HEAD, value: { userId: 'user-1' } }));
    });

    it('руководитель может перестать им быть, если есть другой руководитель', () => {
      expect(() => member(StudioRole.HEAD).ensureCanStopBeingHead(2)).not.toThrow();
    });

    it('для сотрудника проверка не нужна', () => {
      expect(() => member(StudioRole.MEMBER).ensureCanStopBeingHead(1)).not.toThrow();
    });
  });

  it('toDto отдаёт только публичные поля пользователя', () => {
    const user = { id: 'user-1', name: 'Боря', email: 'borya@x.ru', passwordHash: 'secret' };

    expect(member(StudioRole.MEMBER).toDto(user)).toEqual({
      user: { id: 'user-1', name: 'Боря', email: 'borya@x.ru' },
      role: StudioRole.MEMBER,
      joinedAt: '2026-11-20T10:00:00.000Z',
    });
  });
});
