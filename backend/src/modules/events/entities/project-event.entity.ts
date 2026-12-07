import { Priority, ProjectEventDto, RsvpStatus, Stage, TaskType } from '@hlopushka/shared';

import { IChronologicalItem } from '@/core/iterators';

/** Данные автора (организатора) события для доменной модели и экспорта `.ics`. */
export interface ProjectEventCreator {
  readonly id: string;
  readonly name: string;
  readonly email: string;
}

/** Данные участника смены/события с его статусом RSVP. */
export interface ProjectEventParticipantRecord {
  readonly userId: string;
  readonly name: string;
  readonly email: string;
  readonly rsvpStatus: RsvpStatus;
  readonly respondedAt: Date | null;
}

/** Данные для создания календарного события проекта. */
export interface CreateProjectEventData {
  projectId: string;
  title: string;
  description: string | null;
  location: string | null;
  startAt: Date;
  endAt: Date;
  allDay: boolean;
  createdById: string;
  participantIds: string[];
}

/** Данные для обновления календарного события проекта. */
export interface UpdateProjectEventData {
  title?: string;
  description?: string | null;
  location?: string | null;
  startAt?: Date;
  endAt?: Date;
  allDay?: boolean;
  participantIds?: string[];
  bumpSequence?: boolean;
}

/** Фильтр по временному диапазону для выборки событий и дедлайнов. */
export interface DateRangeFilter {
  from?: Date;
  to?: Date;
}

/** Краткие сведения о проекте студии для сводного календаря. */
export interface StudioProjectSummary {
  readonly id: string;
  readonly title: string;
  readonly dueDate: Date | null;
}

/** Запись дедлайна задачи для построения сводного календаря студии. */
export interface CalendarTaskDeadlineRecord {
  readonly id: string;
  readonly projectId: string;
  readonly projectTitle: string;
  readonly title: string;
  readonly stage: Stage;
  readonly type: TaskType;
  readonly priority: Priority;
  readonly deadline: Date;
  readonly assignee: { readonly id: string; readonly name: string } | null;
}

/**
 * Доменная модель съёмочной смены или календарного события проекта.
 * Реализует `IChronologicalItem` для упорядоченного обхода через `CalendarEventIterator`.
 */
export class ProjectEventRecord implements IChronologicalItem {
  constructor(
    public readonly id: string,
    public readonly projectId: string,
    public readonly projectTitle: string,
    public readonly title: string,
    public readonly description: string | null,
    public readonly location: string | null,
    public readonly startAt: Date,
    public readonly endAt: Date,
    public readonly allDay: boolean,
    public readonly createdBy: ProjectEventCreator,
    public readonly sequence: number,
    public readonly participants: readonly ProjectEventParticipantRecord[],
    public readonly createdAt: Date,
    public readonly updatedAt: Date,
  ) {}

  /** Преобразует доменную запись события в DTO-контракт API. */
  public toDto(): ProjectEventDto {
    return {
      id: this.id,
      projectId: this.projectId,
      projectTitle: this.projectTitle,
      title: this.title,
      description: this.description,
      location: this.location,
      startAt: this.startAt.toISOString(),
      endAt: this.endAt.toISOString(),
      allDay: this.allDay,
      createdBy: { id: this.createdBy.id, name: this.createdBy.name },
      sequence: this.sequence,
      participants: this.participants.map((participant) => ({
        userId: participant.userId,
        name: participant.name,
        email: participant.email,
        rsvpStatus: participant.rsvpStatus,
        respondedAt: participant.respondedAt ? participant.respondedAt.toISOString() : null,
      })),
      createdAt: this.createdAt.toISOString(),
      updatedAt: this.updatedAt.toISOString(),
    };
  }
}
