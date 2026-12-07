'use client';

import {
  AlertTriangle,
  CalendarClock,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  Flag,
  MapPin,
  Plus,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';

import {
  RSVP_STATUS_LABELS,
  RsvpStatus,
  STAGE_LABELS,
  type CalendarProjectDueDateDto,
  type CalendarTaskDeadlineDto,
  type ProjectEventDto,
} from '@hlopushka/shared';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

import {
  deadlineOccursOnDay,
  eventOccursOnDay,
  formatDayHeader,
  formatEventTimeRange,
  formatMonthHeading,
  formatWeekHeading,
  getMonthGridDays,
  getWeekDays,
  parseDateKey,
  toDateKey,
  type CalendarViewMode,
} from '@/features/calendar/calendar-utils';
import { cn } from '@/lib/utils';

import { CalendarSubscribeDialog } from './calendar-subscribe-dialog';

/** Пропсы компонента календаря смен и дедлайнов проекта или студии. */
export interface CalendarViewProps {
  events: ProjectEventDto[];
  deadlines: CalendarTaskDeadlineDto[];
  /** Даты сдачи проектов (`Project.dueDate`) для отображения в календаре. */
  projectDueDates?: CalendarProjectDueDateDto[];
  /** Передаётся в сводном календаре студии для фильтра по проекту и показа названия проекта на карточке. */
  projects?: Array<{ id: string; title: string }>;
  selectedProjectId?: string;
  onProjectFilterChange?: (projectId: string) => void;
  currentUserId?: string;
  canCreate?: boolean;
  onCreateClick?: (defaultDate?: string) => void;
  onEventClick: (event: ProjectEventDto) => void;
  isLoading?: boolean;
}

const WEEKDAY_LABELS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'] as const;

const VIEW_MODES: ReadonlyArray<{ mode: CalendarViewMode; label: string }> = [
  { mode: 'month', label: 'Месяц' },
  { mode: 'week', label: 'Неделя' },
  { mode: 'list', label: 'Список' },
];

const DEADLINE_TIME_FORMATTER = new Intl.DateTimeFormat('ru-RU', {
  hour: '2-digit',
  minute: '2-digit',
});

function formatDeadlineTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return DEADLINE_TIME_FORMATTER.format(date);
}

function getRsvpBadgeClassName(status: RsvpStatus): string {
  if (status === RsvpStatus.ACCEPTED) {
    return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-400/15 dark:text-emerald-300';
  }
  if (status === RsvpStatus.DECLINED) {
    return 'border-destructive/40 bg-destructive/10 text-destructive';
  }
  return 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/15 dark:text-amber-300';
}

function getMyRsvpStatus(event: ProjectEventDto, currentUserId?: string): RsvpStatus | null {
  if (!currentUserId) return null;
  const participant = event.participants.find((item) => item.userId === currentUserId);
  return participant ? participant.rsvpStatus : null;
}

interface DayGroup {
  dateKey: string;
  date: Date;
  events: ProjectEventDto[];
  deadlines: CalendarTaskDeadlineDto[];
  projectDueDates: CalendarProjectDueDateDto[];
}

/** Интерактивный календарь смен и дедлайнов задач в режимах «Месяц», «Неделя» и «Список». */
export function CalendarView({
  events,
  deadlines,
  projectDueDates = [],
  projects,
  selectedProjectId,
  onProjectFilterChange,
  currentUserId,
  canCreate = false,
  onCreateClick,
  onEventClick,
  isLoading = false,
}: CalendarViewProps) {
  const [viewMode, setViewMode] = useState<CalendarViewMode>('month');
  const [anchorDate, setAnchorDate] = useState<Date>(() => new Date());
  const [showDeadlines, setShowDeadlines] = useState(true);

  const isStudioMode = Boolean(projects);
  const todayKey = toDateKey(new Date());

  const visibleDeadlines = useMemo(
    () => (showDeadlines ? deadlines : []),
    [deadlines, showDeadlines],
  );

  const sortedEvents = useMemo(
    () =>
      [...events].sort(
        (a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime(),
      ),
    [events],
  );

  const sortedDeadlines = useMemo(
    () =>
      [...visibleDeadlines].sort(
        (a, b) => new Date(a.deadline).getTime() - new Date(b.deadline).getTime(),
      ),
    [visibleDeadlines],
  );

  const monthDays = useMemo(() => getMonthGridDays(anchorDate), [anchorDate]);
  const weekDays = useMemo(() => getWeekDays(anchorDate), [anchorDate]);

  const listGroups = useMemo<DayGroup[]>(() => {
    const map = new Map<string, DayGroup>();

    const ensureGroup = (dateKey: string): DayGroup => {
      const existing = map.get(dateKey);
      if (existing) return existing;
      const created: DayGroup = {
        dateKey,
        date: parseDateKey(dateKey),
        events: [],
        deadlines: [],
        projectDueDates: [],
      };
      map.set(dateKey, created);
      return created;
    };

    for (const event of sortedEvents) {
      const start = new Date(event.startAt);
      if (Number.isNaN(start.getTime())) continue;
      ensureGroup(toDateKey(start)).events.push(event);
    }

    for (const deadline of sortedDeadlines) {
      const due = new Date(deadline.deadline);
      if (Number.isNaN(due.getTime())) continue;
      ensureGroup(toDateKey(due)).deadlines.push(deadline);
    }

    for (const projectDue of projectDueDates) {
      if (!projectDue.dueDate) continue;
      ensureGroup(projectDue.dueDate).projectDueDates.push(projectDue);
    }

    return Array.from(map.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  }, [projectDueDates, sortedDeadlines, sortedEvents]);

  const periodHeading = useMemo(() => {
    if (viewMode === 'month') return formatMonthHeading(anchorDate);
    if (viewMode === 'week') return formatWeekHeading(weekDays);
    return 'Ближайшие смены и дедлайны';
  }, [anchorDate, viewMode, weekDays]);

  const handlePrevPeriod = () => {
    setAnchorDate((prev) => {
      if (viewMode === 'week') {
        return new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() - 7);
      }
      return new Date(prev.getFullYear(), prev.getMonth() - 1, 1);
    });
  };

  const handleNextPeriod = () => {
    setAnchorDate((prev) => {
      if (viewMode === 'week') {
        return new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + 7);
      }
      return new Date(prev.getFullYear(), prev.getMonth() + 1, 1);
    });
  };

  const handleToday = () => {
    setAnchorDate(new Date());
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-background p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1" role="group" aria-label="Навигация по периоду">
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label="Предыдущий период"
              onClick={handlePrevPeriod}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={handleToday}>
              Сегодня
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label="Следующий период"
              onClick={handleNextPeriod}
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>

          <h2 className="pl-1 text-base font-semibold capitalize tracking-tight sm:text-lg">
            {periodHeading}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Режим отображения календаря"
            className="inline-flex items-center rounded-lg border bg-muted/40 p-0.5"
          >
            {VIEW_MODES.map(({ mode, label }) => {
              const active = viewMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={active}
                  data-testid={`calendar-view-${mode}`}
                  onClick={() => setViewMode(mode)}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-xs font-medium transition-colors sm:text-sm',
                    active
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <label className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-lg border bg-background px-2.5 text-xs font-medium text-foreground select-none hover:bg-muted/50 sm:text-sm">
            <input
              type="checkbox"
              checked={showDeadlines}
              onChange={(event) => setShowDeadlines(event.target.checked)}
              className="size-3.5 accent-primary"
            />
            <span>Дедлайны задач</span>
          </label>

          {projects && onProjectFilterChange && (
            <select
              aria-label="Фильтр по проекту"
              value={selectedProjectId ?? ''}
              onChange={(event) => onProjectFilterChange(event.target.value)}
              className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs font-medium text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 sm:text-sm"
            >
              <option value="">Все проекты</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.title}
                </option>
              ))}
            </select>
          )}

          <CalendarSubscribeDialog />

          {canCreate && onCreateClick && (
            <Button
              type="button"
              size="sm"
              data-testid="create-event-button"
              onClick={() => onCreateClick()}
            >
              <Plus className="size-4" />
              Новая смена
            </Button>
          )}
        </div>
      </div>

      {isLoading ? (
        <div
          className="grid gap-3 rounded-xl border bg-background p-4 sm:grid-cols-2 lg:grid-cols-7"
          data-testid="calendar-loading"
        >
          {Array.from({ length: viewMode === 'list' ? 4 : 7 }, (_, index) => (
            <div key={index} className="h-32 animate-pulse rounded-lg bg-muted" />
          ))}
        </div>
      ) : viewMode === 'month' ? (
        <div className="overflow-x-auto rounded-xl border bg-background">
          <div className="min-w-[720px]">
            <div className="grid grid-cols-7 border-b bg-muted/40">
              {WEEKDAY_LABELS.map((label) => (
                <div
                  key={label}
                  className="px-2.5 py-2 text-center text-xs font-medium text-muted-foreground"
                >
                  {label}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7 divide-x divide-y">
              {monthDays.map((day) => {
                const dayKey = toDateKey(day);
                const isToday = dayKey === todayKey;
                const isCurrentMonth = day.getMonth() === anchorDate.getMonth();
                const dayEvents = sortedEvents.filter((event) =>
                  eventOccursOnDay(event, dayKey),
                );
                const dayDeadlines = sortedDeadlines.filter((deadline) =>
                  deadlineOccursOnDay(deadline.deadline, dayKey),
                );

                return (
                  <div
                    key={dayKey}
                    data-testid={`calendar-day-${dayKey}`}
                    className={cn(
                      'group flex min-h-[124px] flex-col gap-1.5 p-2 transition-colors',
                      !isCurrentMonth && 'bg-muted/25 text-muted-foreground',
                      isToday && 'bg-primary/[0.04]',
                    )}
                  >
                    <div className="flex items-center justify-between gap-1">
                      {canCreate && onCreateClick ? (
                        <button
                          type="button"
                          onClick={() => onCreateClick(dayKey)}
                          title="Создать смену на этот день"
                          className={cn(
                            'inline-flex size-6 items-center justify-center rounded-full text-xs font-medium transition-colors hover:bg-muted',
                            isToday &&
                              'bg-primary text-primary-foreground hover:bg-primary/90',
                          )}
                        >
                          {day.getDate()}
                        </button>
                      ) : (
                        <span
                          className={cn(
                            'inline-flex size-6 items-center justify-center rounded-full text-xs font-medium',
                            isToday && 'bg-primary text-primary-foreground',
                          )}
                        >
                          {day.getDate()}
                        </span>
                      )}

                      {canCreate && onCreateClick && (
                        <button
                          type="button"
                          aria-label={`Создать смену на ${dayKey}`}
                          onClick={() => onCreateClick(dayKey)}
                          className="inline-flex size-5 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                        >
                          <Plus className="size-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="flex flex-col gap-1">
                      {projectDueDates
                        .filter((item) => item.dueDate === dayKey)
                        .map((item) => (
                          <Link
                            key={`due-${item.projectId}`}
                            href={`/projects/${item.projectId}/board`}
                            data-testid={`calendar-project-due-${item.projectId}`}
                            title={`Сдача проекта «${item.projectTitle}»`}
                            className="flex w-full items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-1 text-left text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-emerald-400/30 dark:bg-emerald-400/15 dark:text-emerald-200 dark:hover:bg-emerald-400/25"
                          >
                            <Flag className="size-3 shrink-0" aria-hidden="true" />
                            <span className="truncate">
                              Сдача: {item.projectTitle}
                            </span>
                          </Link>
                        ))}

                      {dayEvents.map((event) => (
                        <button
                          key={event.id}
                          type="button"
                          data-testid={`calendar-event-${event.id}`}
                          onClick={() => onEventClick(event)}
                          title={
                            isStudioMode
                              ? `${event.projectTitle}: ${event.title}`
                              : event.title
                          }
                          className="flex w-full cursor-pointer items-center gap-1 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-1.5 py-1 text-left text-xs text-indigo-900 transition-colors hover:bg-indigo-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-indigo-400/30 dark:bg-indigo-400/15 dark:text-indigo-200 dark:hover:bg-indigo-400/25"
                        >
                          <span className="shrink-0 font-medium opacity-80">
                            {formatEventTimeRange(event)}
                          </span>
                          <span className="truncate font-medium">{event.title}</span>
                        </button>
                      ))}

                      {dayDeadlines.map((deadline) => (
                        <Link
                          key={deadline.id}
                          href={`/projects/${deadline.projectId}/board`}
                          data-testid={`calendar-deadline-${deadline.id}`}
                          title={
                            isStudioMode
                              ? `${deadline.projectTitle}: ${deadline.title}`
                              : deadline.title
                          }
                          className={cn(
                            'flex w-full items-center gap-1 rounded-md border px-1.5 py-1 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                            deadline.isOverdue
                              ? 'border-destructive/40 bg-destructive/10 text-destructive hover:bg-destructive/15'
                              : 'border-amber-500/40 bg-amber-500/10 text-amber-800 hover:bg-amber-500/20 dark:border-amber-400/30 dark:bg-amber-400/15 dark:text-amber-200 dark:hover:bg-amber-400/25',
                          )}
                        >
                          {deadline.isOverdue ? (
                            <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                          ) : (
                            <CalendarClock className="size-3 shrink-0" aria-hidden="true" />
                          )}
                          <span className="truncate font-medium">{deadline.title}</span>
                        </Link>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : viewMode === 'week' ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-7">
          {weekDays.map((day) => {
            const dayKey = toDateKey(day);
            const isToday = dayKey === todayKey;
            const dayEvents = sortedEvents.filter((event) => eventOccursOnDay(event, dayKey));
            const dayDeadlines = sortedDeadlines.filter((deadline) =>
              deadlineOccursOnDay(deadline.deadline, dayKey),
            );
            const dayProjectDues = projectDueDates.filter((item) => item.dueDate === dayKey);
            const isEmpty =
              dayEvents.length === 0 && dayDeadlines.length === 0 && dayProjectDues.length === 0;

            return (
              <div
                key={dayKey}
                data-testid={`calendar-week-day-${dayKey}`}
                className={cn(
                  'flex min-h-[260px] flex-col rounded-xl border bg-background',
                  isToday && 'border-primary/50 ring-1 ring-primary/20',
                )}
              >
                <div
                  className={cn(
                    'flex items-center justify-between gap-1 border-b px-3 py-2',
                    isToday && 'bg-primary/[0.06]',
                  )}
                >
                  <span
                    className={cn(
                      'text-xs font-semibold capitalize',
                      isToday ? 'text-primary' : 'text-foreground',
                    )}
                  >
                    {formatDayHeader(day)}
                  </span>
                  {canCreate && onCreateClick && (
                    <button
                      type="button"
                      aria-label={`Создать смену на ${dayKey}`}
                      onClick={() => onCreateClick(dayKey)}
                      className="inline-flex size-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <Plus className="size-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex flex-1 flex-col gap-2 p-2.5">
                  {dayProjectDues.map((item) => (
                    <Link
                      key={`due-${item.projectId}`}
                      href={`/projects/${item.projectId}/board`}
                      data-testid={`calendar-project-due-${item.projectId}`}
                      className="flex flex-col gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-2.5 text-left transition-colors hover:bg-emerald-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-emerald-400/30 dark:bg-emerald-400/15"
                    >
                      <span className="flex items-center gap-1 text-[11px] font-medium text-emerald-800 dark:text-emerald-200">
                        <Flag className="size-3 shrink-0" aria-hidden="true" />
                        Сдача проекта
                      </span>
                      <span className="text-sm font-semibold leading-snug text-foreground">
                        {item.projectTitle}
                      </span>
                    </Link>
                  ))}

                  {dayEvents.map((event) => {
                    const myRsvp = getMyRsvpStatus(event, currentUserId);
                    return (
                      <button
                        key={event.id}
                        type="button"
                        data-testid={`calendar-event-${event.id}`}
                        onClick={() => onEventClick(event)}
                        className="flex w-full cursor-pointer flex-col gap-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 p-2.5 text-left transition-colors hover:bg-indigo-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-indigo-400/30 dark:bg-indigo-400/15 dark:hover:bg-indigo-400/20"
                      >
                        <span className="flex items-center gap-1 text-[11px] font-medium text-indigo-800 dark:text-indigo-200">
                          <Clock className="size-3 shrink-0" aria-hidden="true" />
                          {formatEventTimeRange(event)}
                        </span>

                        <span className="text-sm font-semibold leading-snug text-foreground">
                          {event.title}
                        </span>

                        {isStudioMode && (
                          <span className="text-[11px] font-medium text-muted-foreground">
                            {event.projectTitle}
                          </span>
                        )}

                        {event.location && (
                          <span className="flex items-center gap-1 text-xs text-muted-foreground">
                            <MapPin className="size-3 shrink-0" aria-hidden="true" />
                            <span className="truncate">{event.location}</span>
                          </span>
                        )}

                        <div className="mt-0.5 flex flex-wrap items-center justify-between gap-1.5">
                          <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                            <Users className="size-3 shrink-0" aria-hidden="true" />
                            {event.participants.length}
                          </span>
                          {myRsvp && (
                            <Badge
                              variant="outline"
                              className={cn(
                                'h-5 px-1.5 text-[10px]',
                                getRsvpBadgeClassName(myRsvp),
                              )}
                            >
                              {RSVP_STATUS_LABELS[myRsvp]}
                            </Badge>
                          )}
                        </div>
                      </button>
                    );
                  })}

                  {dayDeadlines.map((deadline) => (
                    <Link
                      key={deadline.id}
                      href={`/projects/${deadline.projectId}/board`}
                      data-testid={`calendar-deadline-${deadline.id}`}
                      className={cn(
                        'flex w-full flex-col gap-1 rounded-lg border p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        deadline.isOverdue
                          ? 'border-destructive/40 bg-destructive/10 hover:bg-destructive/15'
                          : 'border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/15 dark:border-amber-400/30 dark:bg-amber-400/15 dark:hover:bg-amber-400/20',
                      )}
                    >
                      <span
                        className={cn(
                          'flex items-center gap-1 text-[11px] font-medium',
                          deadline.isOverdue
                            ? 'text-destructive'
                            : 'text-amber-800 dark:text-amber-200',
                        )}
                      >
                        {deadline.isOverdue ? (
                          <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                        ) : (
                          <CalendarClock className="size-3 shrink-0" aria-hidden="true" />
                        )}
                        {deadline.isOverdue ? 'Просрочен' : 'Дедлайн'}{' '}
                        {formatDeadlineTime(deadline.deadline)}
                      </span>
                      <span className="text-xs font-semibold leading-snug text-foreground">
                        {deadline.title}
                      </span>
                      {isStudioMode && (
                        <span className="text-[11px] text-muted-foreground">
                          {deadline.projectTitle}
                        </span>
                      )}
                      <span className="text-[11px] text-muted-foreground">
                        {STAGE_LABELS[deadline.stage]}
                        {deadline.assignee ? ` · ${deadline.assignee.name}` : ''}
                      </span>
                    </Link>
                  ))}

                  {isEmpty && (
                    <p className="py-4 text-center text-xs text-muted-foreground/70">
                      Нет событий
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : listGroups.length === 0 ? (
        <div
          className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed bg-background px-6 py-12 text-center"
          data-testid="calendar-empty-state"
        >
          <div className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <CalendarDays className="size-6" />
          </div>
          <div className="space-y-1">
            <h3 className="text-base font-semibold">Смен и дедлайнов пока нет</h3>
            <p className="max-w-sm text-sm text-muted-foreground">
              {showDeadlines
                ? 'В выбранном фильтре нет запланированных смен или дедлайнов задач.'
                : 'В выбранном фильтре нет запланированных смен. Включите показ дедлайнов или создайте новую смену.'}
            </p>
          </div>
          {canCreate && onCreateClick && (
            <Button type="button" size="sm" onClick={() => onCreateClick()}>
              <Plus className="size-4" />
              Новая смена
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-4" data-testid="calendar-list-view">
          {listGroups.map((group) => {
            const isToday = group.dateKey === todayKey;
            return (
              <section
                key={group.dateKey}
                className="overflow-hidden rounded-xl border bg-background"
              >
                <div
                  className={cn(
                    'flex items-center justify-between gap-2 border-b bg-muted/35 px-4 py-2.5',
                    isToday && 'bg-primary/[0.06]',
                  )}
                >
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold capitalize">
                      {formatDayHeader(group.date)}
                    </h3>
                    {isToday && <Badge variant="default">Сегодня</Badge>}
                  </div>
                  {canCreate && onCreateClick && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => onCreateClick(group.dateKey)}
                    >
                      <Plus className="size-3.5" />
                      Смена
                    </Button>
                  )}
                </div>

                <div className="divide-y">
                  {group.projectDueDates.map((item) => (
                    <Link
                      key={`due-${item.projectId}`}
                      href={`/projects/${item.projectId}/board`}
                      data-testid={`calendar-project-due-${item.projectId}`}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge
                            variant="outline"
                            className="border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:border-emerald-400/30 dark:bg-emerald-400/15 dark:text-emerald-200"
                          >
                            <Flag className="size-3" />
                            Сдача проекта
                          </Badge>
                        </div>
                        <p className="text-sm font-semibold text-foreground">{item.projectTitle}</p>
                      </div>
                    </Link>
                  ))}

                  {group.events.map((event) => {
                    const myRsvp = getMyRsvpStatus(event, currentUserId);
                    return (
                      <button
                        key={event.id}
                        type="button"
                        data-testid={`calendar-event-${event.id}`}
                        onClick={() => onEventClick(event)}
                        className="flex w-full cursor-pointer flex-wrap items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge
                              variant="outline"
                              className="border-indigo-500/40 bg-indigo-500/10 text-indigo-800 dark:border-indigo-400/30 dark:bg-indigo-400/15 dark:text-indigo-200"
                            >
                              <Clock className="size-3" />
                              {formatEventTimeRange(event)}
                            </Badge>
                            {isStudioMode && (
                              <Badge variant="secondary">{event.projectTitle}</Badge>
                            )}
                            {myRsvp && (
                              <Badge
                                variant="outline"
                                className={getRsvpBadgeClassName(myRsvp)}
                              >
                                {RSVP_STATUS_LABELS[myRsvp]}
                              </Badge>
                            )}
                          </div>
                          <p className="text-sm font-semibold text-foreground">{event.title}</p>
                          <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                            {event.location && (
                              <span className="inline-flex items-center gap-1">
                                <MapPin className="size-3.5 shrink-0" aria-hidden="true" />
                                {event.location}
                              </span>
                            )}
                            <span className="inline-flex items-center gap-1">
                              <Users className="size-3.5 shrink-0" aria-hidden="true" />
                              Участников: {event.participants.length}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}

                  {group.deadlines.map((deadline) => (
                    <Link
                      key={deadline.id}
                      href={`/projects/${deadline.projectId}/board`}
                      data-testid={`calendar-deadline-${deadline.id}`}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge
                            variant={deadline.isOverdue ? 'destructive' : 'outline'}
                            className={cn(
                              !deadline.isOverdue &&
                                'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:border-amber-400/30 dark:bg-amber-400/15 dark:text-amber-200',
                            )}
                          >
                            {deadline.isOverdue ? (
                              <AlertTriangle className="size-3" />
                            ) : (
                              <CalendarClock className="size-3" />
                            )}
                            {deadline.isOverdue ? 'Просроченный дедлайн' : 'Дедлайн задачи'}{' '}
                            {formatDeadlineTime(deadline.deadline)}
                          </Badge>
                          {isStudioMode && (
                            <Badge variant="secondary">{deadline.projectTitle}</Badge>
                          )}
                          <Badge variant="outline">{STAGE_LABELS[deadline.stage]}</Badge>
                        </div>
                        <p className="text-sm font-semibold text-foreground">{deadline.title}</p>
                        <p className="text-xs text-muted-foreground">
                          {deadline.assignee
                            ? `Исполнитель: ${deadline.assignee.name}`
                            : 'Без исполнителя'}
                        </p>
                      </div>
                    </Link>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
