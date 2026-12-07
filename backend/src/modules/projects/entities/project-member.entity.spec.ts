import { ProjectMember } from './project-member.entity';

describe('ProjectMember', () => {
  it('toDto отдаёт только публичные поля пользователя и время подключения', () => {
    const member = new ProjectMember('project-1', 'user-1', new Date('2026-11-20T10:00:00.000Z'));
    const user = { id: 'user-1', name: 'Боря', email: 'borya@x.ru', passwordHash: 'secret' };

    expect(member.toDto(user)).toEqual({
      user: { id: 'user-1', name: 'Боря', email: 'borya@x.ru' },
      joinedAt: '2026-11-20T10:00:00.000Z',
    });
  });
});
