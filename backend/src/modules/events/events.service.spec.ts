import { Priority, RsvpStatus, Stage, StudioRole, TaskType } from '@hlopushka/shared';

import {
  AccessDeniedException,
  ErrorCodes,
  NotFoundException,
  ValidationException,
} from '@/core/exceptions';
import { AppLogger } from '@/core/patterns/singleton';

import { ICalendarInviteEmail, ICalendarInviteSender } from '@/infrastructure/mail';

import { ProjectMember } from '@/modules/projects/entities/project-member.entity';
import { Project } from '@/modules/projects/entities/project.entity';
import { MemberDetails } from '@/modules/projects/projects.repository';
import { ProjectsService } from '@/modules/projects/projects.service';

import {
  CalendarTaskDeadlineRecord,
  CreateProjectEventData,
  DateRangeFilter,
  ProjectEventParticipantRecord,
  ProjectEventRecord,
  StudioProjectSummary,
  UpdateProjectEventData,
} from './entities/project-event.entity';
import { EventsRepository } from './events.repository';
import { EventsService, INVITE_SEND_TIMEOUT_MS } from './events.service';

const STUDIO_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_1 = '22222222-2222-4222-8222-222222222222';
const PROJECT_2 = '33333333-3333-4333-8333-333333333333';
const UNKNOWN_PROJECT = '44444444-4444-4444-8444-444444444444';

const ANYA_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BORYA_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const VIKA_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const NOW = new Date('2026-12-07T12:00:00.000Z');

const USERS: Record<string, { id: string; name: string; email: string }> = {
  [ANYA_ID]: { id: ANYA_ID, name: 'Аня', email: 'anya@hlopushka.test' },
  [BORYA_ID]: { id: BORYA_ID, name: 'Боря', email: 'borya@hlopushka.test' },
  [VIKA_ID]: { id: VIKA_ID, name: 'Вика', email: 'vika@hlopushka.test' },
};

function requireUser(userId: string): { id: string; name: string; email: string } {
  const user = USERS[userId];
  if (!user) throw new Error(`Unknown test user: ${userId}`);
  return user;
}

const PROJECTS_META: Record<string, { id: string; studioId: string; title: string }> = {
  [PROJECT_1]: { id: PROJECT_1, studioId: STUDIO_ID, title: 'Клип' },
  [PROJECT_2]: { id: PROJECT_2, studioId: STUDIO_ID, title: 'Реклама' },
};

class FakeEventsRepository {
  public readonly store = new Map<string, ProjectEventRecord>();
  public readonly deadlines: CalendarTaskDeadlineRecord[] = [];
  public readonly projectMembers = new Map<string, Set<string>>([
    [PROJECT_1, new Set([ANYA_ID, BORYA_ID])],
    [PROJECT_2, new Set([ANYA_ID])],
  ]);
  public lastUpdateData: UpdateProjectEventData | null = null;
  private seqCounter = 0;

  public async findById(id: string): Promise<ProjectEventRecord | null> {
    return this.store.get(id) ?? null;
  }

  public async findByIdInProject(projectId: string, eventId: string): Promise<ProjectEventRecord | null> {
    const found = this.store.get(eventId);
    return found && found.projectId === projectId ? found : null;
  }

  public async findByProject(projectId: string, _range?: DateRangeFilter): Promise<ProjectEventRecord[]> {
    return [...this.store.values()].filter((event) => event.projectId === projectId);
  }

  public async findByProjects(
    projectIds: string[],
    _range?: DateRangeFilter,
  ): Promise<ProjectEventRecord[]> {
    const allowed = new Set(projectIds);
    return [...this.store.values()].filter((event) => allowed.has(event.projectId));
  }

  public async findTaskDeadlinesByProjects(
    projectIds: string[],
    _range?: DateRangeFilter,
  ): Promise<CalendarTaskDeadlineRecord[]> {
    const allowed = new Set(projectIds);
    return this.deadlines.filter((deadline) => allowed.has(deadline.projectId));
  }

  public async findAccessibleStudioProjects(
    studioId: string,
    userId: string,
    isHead: boolean,
  ): Promise<StudioProjectSummary[]> {
    return Object.values(PROJECTS_META)
      .filter((project) => {
        if (project.studioId !== studioId) return false;
        if (isHead) return true;
        return this.projectMembers.get(project.id)?.has(userId) ?? false;
      })
      .map((project) => ({ id: project.id, title: project.title, dueDate: null }));
  }

  public async create(data: CreateProjectEventData): Promise<ProjectEventRecord> {
    this.seqCounter += 1;
    const id = `00000000-0000-4000-8000-${String(this.seqCounter).padStart(12, '0')}`;
    const creator = requireUser(data.createdById);
    const participants: ProjectEventParticipantRecord[] = data.participantIds.map((userId) => {
      const user = requireUser(userId);
      return {
        userId,
        name: user.name,
        email: user.email,
        rsvpStatus: RsvpStatus.PENDING,
        respondedAt: null,
      };
    });

    const record = new ProjectEventRecord(
      id,
      data.projectId,
      PROJECTS_META[data.projectId]?.title ?? 'Проект',
      data.title,
      data.description,
      data.location,
      data.startAt,
      data.endAt,
      data.allDay,
      creator,
      0,
      participants,
      NOW,
      NOW,
    );
    this.store.set(id, record);
    return record;
  }

  public async update(id: string, data: UpdateProjectEventData): Promise<ProjectEventRecord> {
    this.lastUpdateData = data;
    const existing = this.store.get(id);
    if (!existing) {
      throw new NotFoundException('Событие не найдено', id, ErrorCodes.EVENT_NOT_FOUND);
    }

    let nextParticipants: readonly ProjectEventParticipantRecord[] = existing.participants;
    if (data.participantIds !== undefined) {
      const existingById = new Map(existing.participants.map((p) => [p.userId, p]));
      nextParticipants = data.participantIds.map((userId) => {
        const kept = existingById.get(userId);
        if (kept) return kept;
        const user = requireUser(userId);
        return {
          userId,
          name: user.name,
          email: user.email,
          rsvpStatus: RsvpStatus.PENDING,
          respondedAt: null,
        };
      });
    }

    const updated = new ProjectEventRecord(
      existing.id,
      existing.projectId,
      existing.projectTitle,
      data.title !== undefined ? data.title : existing.title,
      data.description !== undefined ? data.description : existing.description,
      data.location !== undefined ? data.location : existing.location,
      data.startAt !== undefined ? data.startAt : existing.startAt,
      data.endAt !== undefined ? data.endAt : existing.endAt,
      data.allDay !== undefined ? data.allDay : existing.allDay,
      existing.createdBy,
      data.bumpSequence ? existing.sequence + 1 : existing.sequence,
      nextParticipants,
      existing.createdAt,
      new Date(existing.updatedAt.getTime() + 1000),
    );
    this.store.set(id, updated);
    return updated;
  }

  public async delete(id: string): Promise<void> {
    if (!this.store.delete(id)) {
      throw new NotFoundException('Событие не найдено', id, ErrorCodes.EVENT_NOT_FOUND);
    }
  }

  public async updateParticipantRsvp(
    eventId: string,
    userId: string,
    rsvpStatus: RsvpStatus,
  ): Promise<ProjectEventRecord> {
    const existing = this.store.get(eventId);
    if (!existing) {
      throw new NotFoundException('Событие не найдено', eventId, ErrorCodes.EVENT_NOT_FOUND);
    }

    const respondedAt = new Date('2026-12-08T09:00:00.000Z');
    const updatedParticipants = existing.participants.map((p) =>
      p.userId === userId ? { ...p, rsvpStatus, respondedAt } : p,
    );

    const updated = new ProjectEventRecord(
      existing.id,
      existing.projectId,
      existing.projectTitle,
      existing.title,
      existing.description,
      existing.location,
      existing.startAt,
      existing.endAt,
      existing.allDay,
      existing.createdBy,
      existing.sequence,
      updatedParticipants,
      existing.createdAt,
      respondedAt,
    );
    this.store.set(eventId, updated);
    return updated;
  }
}

class FakeProjectsService {
  constructor(private readonly projectMembers: Map<string, Set<string>>) {}

  public async listMembers(projectId: string): Promise<MemberDetails[]> {
    const ids = [...(this.projectMembers.get(projectId) ?? [])];
    return ids.map((userId) => ({
      member: new ProjectMember(projectId, userId, NOW),
      user: requireUser(userId),
    }));
  }

  public async getById(projectId: string): Promise<Project> {
    const meta = PROJECTS_META[projectId];
    if (!meta) {
      throw new NotFoundException('Проект не найден', projectId, ErrorCodes.PROJECT_NOT_FOUND);
    }
    return new Project(meta.id, meta.studioId, meta.title, null, null, NOW, NOW);
  }
}

class FakeInviteSender implements ICalendarInviteSender {
  public readonly sent: ICalendarInviteEmail[] = [];
  public failNext = false;

  public async sendInvite(payload: ICalendarInviteEmail): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('SMTP connection refused');
    }
    this.sent.push(payload);
  }

  public dispose(): void {
    // Ничего освобождать не требуется.
  }
}

describe('EventsService (002-calendar-shifts, Issue #50)', () => {
  let repo: FakeEventsRepository;
  let projects: FakeProjectsService;
  let sender: FakeInviteSender;
  let service: EventsService;

  beforeEach(() => {
    repo = new FakeEventsRepository();
    projects = new FakeProjectsService(repo.projectMembers);
    sender = new FakeInviteSender();
    service = new EventsService(
      repo as unknown as EventsRepository,
      projects as unknown as ProjectsService,
      sender,
    );
  });

  describe('create', () => {
    it('создаёт событие, дедуплицирует участников и отправляет REQUEST-приглашение', async () => {
      const created = await service.create(PROJECT_1, ANYA_ID, {
        title: '  Съёмка клипа  ',
        description: 'Павильон №2',
        location: '  Мосфильм  ',
        startAt: '2026-12-10T08:00:00.000Z',
        endAt: '2026-12-10T18:00:00.000Z',
        participantIds: [ANYA_ID, BORYA_ID, ANYA_ID.toUpperCase()],
      });

      expect(created.title).toBe('Съёмка клипа');
      expect(created.location).toBe('Мосфильм');
      expect(created.sequence).toBe(0);
      expect(created.participants).toHaveLength(2);
      expect(created.participants.map((p) => p.userId)).toEqual([ANYA_ID, BORYA_ID]);
      expect(created.participants.every((p) => p.rsvpStatus === RsvpStatus.PENDING)).toBe(true);

      expect(sender.sent).toHaveLength(1);
      const sentMail = sender.sent[0]!;
      expect(sentMail.method).toBe('REQUEST');
      expect(sentMail.to.map((r) => r.email)).toEqual([
        'anya@hlopushka.test',
        'borya@hlopushka.test',
      ]);
      expect(sentMail.icsContent).toContain('METHOD:REQUEST');
      expect(sentMail.icsContent).toContain(`UID:event-${created.id}@hlopushka`);
      expect(sentMail.icsContent).toContain('SEQUENCE:0');
    });

    it('не отправляет письма, если событие создано без участников', async () => {
      const created = await service.create(PROJECT_1, ANYA_ID, {
        title: 'Технический день',
        startAt: '2026-12-12T00:00:00.000Z',
        endAt: '2026-12-12T00:00:00.000Z',
        allDay: true,
      });

      expect(created.allDay).toBe(true);
      expect(created.participants).toEqual([]);
      expect(sender.sent).toHaveLength(0);
    });

    it('логирует ошибку отправки почты и не ломает создание события', async () => {
      const errorSpy = jest.spyOn(AppLogger.getInstance(), 'error').mockImplementation(() => undefined);
      sender.failNext = true;

      const created = await service.create(PROJECT_1, ANYA_ID, {
        title: 'Смена при сбое SMTP',
        startAt: '2026-12-11T09:00:00.000Z',
        endAt: '2026-12-11T15:00:00.000Z',
        participantIds: [BORYA_ID],
      });

      expect(created.title).toBe('Смена при сбое SMTP');
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('SMTP connection refused'),
        'EventsService',
      );
      errorSpy.mockRestore();
    });

    it('перехватывает ошибку сборки .ics внутри sendInviteSafe и не ломает создание события', async () => {
      const errorSpy = jest.spyOn(AppLogger.getInstance(), 'error').mockImplementation(() => undefined);
      const originalEmail = USERS[BORYA_ID]!.email;
      USERS[BORYA_ID]!.email = 'borya@hlopushka.test\r\nX-INJECTED:1';

      try {
        const created = await service.create(PROJECT_1, ANYA_ID, {
          title: 'Смена с битым email в БД',
          startAt: '2026-12-11T09:00:00.000Z',
          endAt: '2026-12-11T15:00:00.000Z',
          participantIds: [BORYA_ID],
        });

        expect(created.title).toBe('Смена с битым email в БД');
        expect(sender.sent).toHaveLength(0);
        expect(errorSpy).toHaveBeenCalledWith(
          expect.stringContaining('Не удалось отправить календарное приглашение'),
          'EventsService',
        );
      } finally {
        USERS[BORYA_ID]!.email = originalEmail;
        errorSpy.mockRestore();
      }
    });

    it('не блокирует создание события бесконечно при зависшем SMTP (таймаут sendInviteSafe)', async () => {
      jest.useFakeTimers();
      const errorSpy = jest.spyOn(AppLogger.getInstance(), 'error').mockImplementation(() => undefined);
      jest.spyOn(sender, 'sendInvite').mockImplementation(() => new Promise<void>(() => undefined));

      try {
        const createPromise = service.create(PROJECT_1, ANYA_ID, {
          title: 'Смена при зависшем SMTP',
          startAt: '2026-12-11T09:00:00.000Z',
          endAt: '2026-12-11T15:00:00.000Z',
          participantIds: [BORYA_ID],
        });

        await jest.advanceTimersByTimeAsync(INVITE_SEND_TIMEOUT_MS + 50);
        const created = await createPromise;

        expect(created.title).toBe('Смена при зависшем SMTP');
        expect(errorSpy).toHaveBeenCalledWith(
          expect.stringContaining('Превышен таймаут отправки приглашения'),
          'EventsService',
        );
      } finally {
        errorSpy.mockRestore();
        jest.useRealTimers();
      }
    });

    it('отклоняет событие со временем, если endAt <= startAt (EVENT_TIME_INVALID)', async () => {
      await expect(
        service.create(PROJECT_1, ANYA_ID, {
          title: 'Некорректное время',
          startAt: '2026-12-10T10:00:00.000Z',
          endAt: '2026-12-10T10:00:00.000Z',
          allDay: false,
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.EVENT_TIME_INVALID,
      });
    });

    it('отклоняет allDay-событие, если endAt < startAt (EVENT_TIME_INVALID)', async () => {
      await expect(
        service.create(PROJECT_1, ANYA_ID, {
          title: 'Обратные даты',
          startAt: '2026-12-12T00:00:00.000Z',
          endAt: '2026-12-11T00:00:00.000Z',
          allDay: true,
        }),
      ).rejects.toBeInstanceOf(ValidationException);
    });

    it('отклоняет участника, не подключённого к проекту (FR-202)', async () => {
      await expect(
        service.create(PROJECT_1, ANYA_ID, {
          title: 'Смена с чужим сотрудником',
          startAt: '2026-12-10T08:00:00.000Z',
          endAt: '2026-12-10T12:00:00.000Z',
          participantIds: [VIKA_ID],
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION,
        message: 'Участником события может быть только участник проекта',
      });
    });
  });

  describe('listByProject', () => {
    it('возвращает события в хронологическом порядке через CalendarEventIterator', async () => {
      const late = await service.create(PROJECT_1, ANYA_ID, {
        title: 'Поздняя смена',
        startAt: '2026-12-15T10:00:00.000Z',
        endAt: '2026-12-15T18:00:00.000Z',
      });
      const early = await service.create(PROJECT_1, ANYA_ID, {
        title: 'Ранняя смена',
        startAt: '2026-12-09T08:00:00.000Z',
        endAt: '2026-12-09T12:00:00.000Z',
      });

      const list = await service.listByProject(PROJECT_1);
      expect(list.map((e) => e.id)).toEqual([early.id, late.id]);
    });
  });

  describe('update', () => {
    it('инкрементирует sequence при изменении значимых полей и шлёт REQUEST всем участникам', async () => {
      const created = await service.create(PROJECT_1, ANYA_ID, {
        title: 'Съёмка',
        location: 'Студия А',
        startAt: '2026-12-10T09:00:00.000Z',
        endAt: '2026-12-10T17:00:00.000Z',
        participantIds: [ANYA_ID, BORYA_ID],
      });
      sender.sent.length = 0;

      const updated = await service.update(PROJECT_1, created.id, {
        location: 'Студия Б',
      });

      expect(updated.sequence).toBe(1);
      expect(repo.lastUpdateData?.bumpSequence).toBe(true);
      expect(sender.sent).toHaveLength(1);
      const sentMail = sender.sent[0]!;
      expect(sentMail.method).toBe('REQUEST');
      expect(sentMail.to.map((r) => r.email)).toEqual([
        'anya@hlopushka.test',
        'borya@hlopushka.test',
      ]);
      expect(sentMail.icsContent).toContain('SEQUENCE:1');
    });

    it('сохраняет RSVP оставшегося участника, шлёт CANCEL снятому и REQUEST только новому', async () => {
      repo.projectMembers.get(PROJECT_1)?.add(VIKA_ID);
      const created = await service.create(PROJECT_1, ANYA_ID, {
        title: 'Скаут локации',
        startAt: '2026-12-10T09:00:00.000Z',
        endAt: '2026-12-10T12:00:00.000Z',
        participantIds: [ANYA_ID, BORYA_ID],
      });
      await service.updateRsvp(PROJECT_1, created.id, ANYA_ID, RsvpStatus.ACCEPTED);
      sender.sent.length = 0;

      const updated = await service.update(PROJECT_1, created.id, {
        participantIds: [ANYA_ID, VIKA_ID],
      });

      expect(updated.sequence).toBe(0);
      expect(repo.lastUpdateData?.bumpSequence).toBe(false);

      const anyaParticipant = updated.participants.find((p) => p.userId === ANYA_ID);
      const vikaParticipant = updated.participants.find((p) => p.userId === VIKA_ID);
      expect(anyaParticipant?.rsvpStatus).toBe(RsvpStatus.ACCEPTED);
      expect(anyaParticipant?.respondedAt).not.toBeNull();
      expect(vikaParticipant?.rsvpStatus).toBe(RsvpStatus.PENDING);

      expect(sender.sent).toHaveLength(2);
      const cancelEmail = sender.sent.find((mail) => mail.method === 'CANCEL');
      const requestEmail = sender.sent.find((mail) => mail.method === 'REQUEST');

      expect(cancelEmail?.to.map((r) => r.email)).toEqual(['borya@hlopushka.test']);
      expect(cancelEmail?.icsContent).toContain('METHOD:CANCEL');
      expect(cancelEmail?.icsContent).toContain('SEQUENCE:1');

      expect(requestEmail?.to.map((r) => r.email)).toEqual(['vika@hlopushka.test']);
      expect(requestEmail?.icsContent).toContain('METHOD:REQUEST');
      expect(requestEmail?.icsContent).toContain('SEQUENCE:0');
    });
  });

  describe('delete', () => {
    it('удаляет событие и рассылает CANCEL с sequence + 1 всем участникам', async () => {
      const created = await service.create(PROJECT_1, ANYA_ID, {
        title: 'Отменяемая смена',
        startAt: '2026-12-14T10:00:00.000Z',
        endAt: '2026-12-14T16:00:00.000Z',
        participantIds: [ANYA_ID, BORYA_ID],
      });
      await service.update(PROJECT_1, created.id, { title: 'Обновлённая смена' });
      sender.sent.length = 0;

      await service.delete(PROJECT_1, created.id);

      expect(repo.store.has(created.id)).toBe(false);
      expect(sender.sent).toHaveLength(1);
      const sentMail = sender.sent[0]!;
      expect(sentMail.method).toBe('CANCEL');
      expect(sentMail.to.map((r) => r.email)).toEqual([
        'anya@hlopushka.test',
        'borya@hlopushka.test',
      ]);
      expect(sentMail.icsContent).toContain('METHOD:CANCEL');
      expect(sentMail.icsContent).toContain('STATUS:CANCELLED');
      expect(sentMail.icsContent).toContain('SEQUENCE:2');
    });
  });

  describe('updateRsvp', () => {
    it('обновляет RSVP для указанного участника события', async () => {
      const created = await service.create(PROJECT_1, ANYA_ID, {
        title: 'Смена',
        startAt: '2026-12-10T10:00:00.000Z',
        endAt: '2026-12-10T14:00:00.000Z',
        participantIds: [BORYA_ID],
      });

      const updated = await service.updateRsvp(PROJECT_1, created.id, BORYA_ID, RsvpStatus.DECLINED);
      const borya = updated.participants.find((p) => p.userId === BORYA_ID);
      expect(borya?.rsvpStatus).toBe(RsvpStatus.DECLINED);
      expect(borya?.respondedAt).not.toBeNull();
    });

    it('запрещает RSVP пользователю, не указанному участником события (ROLE_FORBIDDEN)', async () => {
      const created = await service.create(PROJECT_1, ANYA_ID, {
        title: 'Смена только для Бори',
        startAt: '2026-12-10T10:00:00.000Z',
        endAt: '2026-12-10T14:00:00.000Z',
        participantIds: [BORYA_ID],
      });

      await expect(
        service.updateRsvp(PROJECT_1, created.id, ANYA_ID, RsvpStatus.ACCEPTED),
      ).rejects.toMatchObject({
        code: ErrorCodes.ROLE_FORBIDDEN,
        message: 'Вы не указаны участником этого события',
      });
    });

    it('бросает EVENT_NOT_FOUND для несуществующего события', async () => {
      await expect(
        service.updateRsvp(
          PROJECT_1,
          '99999999-9999-4999-8999-999999999999',
          BORYA_ID,
          RsvpStatus.ACCEPTED,
        ),
      ).rejects.toMatchObject({
        code: ErrorCodes.EVENT_NOT_FOUND,
      });
    });
  });

  describe('buildEventInviteIcs', () => {
    it('формирует валидный RFC 5545 инвайт с METHOD:REQUEST и статусами участников', async () => {
      const created = await service.create(PROJECT_1, ANYA_ID, {
        title: 'Цветокоррекция',
        location: 'Зал 3',
        startAt: '2026-12-10T10:00:00.000Z',
        endAt: '2026-12-10T14:00:00.000Z',
        participantIds: [BORYA_ID],
      });
      await service.updateRsvp(PROJECT_1, created.id, BORYA_ID, RsvpStatus.ACCEPTED);

      const ics = await service.buildEventInviteIcs(PROJECT_1, created.id);
      const unfolded = ics.replace(/\r\n /g, '');
      expect(unfolded).toContain('BEGIN:VCALENDAR');
      expect(unfolded).toContain('METHOD:REQUEST');
      expect(unfolded).toContain(`UID:event-${created.id}@hlopushka`);
      expect(unfolded).toContain('PARTSTAT=ACCEPTED:mailto:borya@hlopushka.test');
      expect(unfolded).toContain('END:VCALENDAR');
    });
  });

  describe('getStudioCalendar', () => {
    beforeEach(async () => {
      await service.create(PROJECT_1, ANYA_ID, {
        title: 'Смена Клип',
        startAt: '2026-12-15T10:00:00.000Z',
        endAt: '2026-12-15T14:00:00.000Z',
        participantIds: [BORYA_ID],
      });
      await service.create(PROJECT_2, ANYA_ID, {
        title: 'Смена Реклама',
        startAt: '2026-12-09T10:00:00.000Z',
        endAt: '2026-12-09T14:00:00.000Z',
        participantIds: [ANYA_ID],
      });

      const pastDeadline = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const futureDeadline = new Date(Date.now() + 24 * 60 * 60 * 1000);

      repo.deadlines.push(
        {
          id: 'task-overdue',
          projectId: PROJECT_1,
          projectTitle: 'Клип',
          title: 'Просроченная съёмка',
          stage: Stage.IN_PROGRESS,
          type: TaskType.SHOOTING,
          priority: Priority.HIGH,
          deadline: pastDeadline,
          assignee: { id: BORYA_ID, name: 'Боря' },
        },
        {
          id: 'task-delivered',
          projectId: PROJECT_1,
          projectTitle: 'Клип',
          title: 'Сданная задача',
          stage: Stage.DONE,
          type: TaskType.OTHER,
          priority: Priority.LOW,
          deadline: pastDeadline,
          assignee: { id: ANYA_ID, name: 'Аня' },
        },
        {
          id: 'task-future',
          projectId: PROJECT_2,
          projectTitle: 'Реклама',
          title: 'Будущий монтаж',
          stage: Stage.TODO,
          type: TaskType.EDITING,
          priority: Priority.MEDIUM,
          deadline: futureDeadline,
          assignee: null,
        },
      );
    });

    it('для HEAD возвращает все проекты студии, отсортированные события и дедлайны с isOverdue', async () => {
      const calendar = await service.getStudioCalendar(STUDIO_ID, ANYA_ID, StudioRole.HEAD);

      expect(calendar.projects.map((p) => p.id)).toEqual([PROJECT_1, PROJECT_2]);
      expect(calendar.events.map((e) => e.title)).toEqual(['Смена Реклама', 'Смена Клип']);
      expect(calendar.deadlines).toHaveLength(3);

      const overdue = calendar.deadlines.find((d) => d.id === 'task-overdue');
      const delivered = calendar.deadlines.find((d) => d.id === 'task-delivered');
      const future = calendar.deadlines.find((d) => d.id === 'task-future');
      expect(overdue?.isOverdue).toBe(true);
      expect(delivered?.isOverdue).toBe(false);
      expect(future?.isOverdue).toBe(false);
    });

    it('для MEMBER возвращает только подключённые проекты и их события/дедлайны', async () => {
      const calendar = await service.getStudioCalendar(STUDIO_ID, BORYA_ID, StudioRole.MEMBER);

      expect(calendar.projects.map((p) => p.id)).toEqual([PROJECT_1]);
      expect(calendar.events.map((e) => e.title)).toEqual(['Смена Клип']);
      expect(calendar.deadlines.map((d) => d.id)).toEqual(['task-overdue', 'task-delivered']);
    });

    it('фильтрует события и дедлайны по доступному projectId, сохраняя список доступных проектов', async () => {
      const calendar = await service.getStudioCalendar(STUDIO_ID, ANYA_ID, StudioRole.HEAD, {
        projectId: PROJECT_1,
      });

      expect(calendar.projects.map((p) => p.id)).toEqual([PROJECT_1, PROJECT_2]);
      expect(calendar.events.map((e) => e.projectId)).toEqual([PROJECT_1]);
      expect(calendar.deadlines.every((d) => d.projectId === PROJECT_1)).toBe(true);
    });

    it('запрещает MEMBER фильтрацию по существующему недоступному проекту (PROJECT_ACCESS_DENIED)', async () => {
      const promise = service.getStudioCalendar(STUDIO_ID, BORYA_ID, StudioRole.MEMBER, {
        projectId: PROJECT_2,
      });
      await expect(promise).rejects.toBeInstanceOf(AccessDeniedException);
      await expect(promise).rejects.toMatchObject({
        code: ErrorCodes.PROJECT_ACCESS_DENIED,
      });
    });

    it('бросает PROJECT_NOT_FOUND при фильтрации по несуществующему projectId', async () => {
      await expect(
        service.getStudioCalendar(STUDIO_ID, BORYA_ID, StudioRole.MEMBER, {
          projectId: UNKNOWN_PROJECT,
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.PROJECT_NOT_FOUND,
      });
    });
  });
});
