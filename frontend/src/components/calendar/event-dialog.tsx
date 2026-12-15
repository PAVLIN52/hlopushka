'use client';

import {
  Calendar,
  Check,
  Clock,
  Download,
  MapPin,
  Trash2,
  User,
  Users,
  X,
} from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';

import {
  RSVP_STATUS_LABELS,
  RsvpStatus,
  type CreateProjectEventDto,
  type ProjectEventDto,
  type ProjectMemberDto,
  type UpdateProjectEventDto,
} from '@hlopushka/shared';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

import { FormField } from '@/components/auth/form-field';
import { toFieldErrors } from '@/features/auth/field-errors';
import { getEventInviteUrl } from '@/features/calendar/api';
import {
  formatEventTimeRange,
  fromLocalInputsToIso,
  toDateKey,
  toLocalDateInput,
  toLocalTimeInput,
} from '@/features/calendar/calendar-utils';
import {
  useCreateProjectEvent,
  useDeleteProjectEvent,
  useUpdateEventRsvp,
  useUpdateProjectEvent,
} from '@/features/calendar/use-project-events';

export interface EventDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  isHead: boolean;
  currentUserId?: string;
  members: ProjectMemberDto[];
  event?: ProjectEventDto | null;
  /** Локальная дата YYYY-MM-DD для предзаполнения при создании новой смены. */
  defaultDate?: string | null;
}

const DEFAULT_START_TIME = '10:00';
const DEFAULT_END_TIME = '18:00';

const fullDateFormatter = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

/** Форматирует дату и время события для режима просмотра. */
function formatEventDateTimeSummary(event: ProjectEventDto): string {
  const start = new Date(event.startAt);
  const end = new Date(event.endAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return formatEventTimeRange(event);
  }

  const startKey = toLocalDateInput(event.startAt);
  const endKey = toLocalDateInput(event.endAt);

  if (startKey === endKey) {
    return `${fullDateFormatter.format(start)} · ${formatEventTimeRange(event)}`;
  }

  if (event.allDay) {
    return `${fullDateFormatter.format(start)} — ${fullDateFormatter.format(end)} · ${formatEventTimeRange(event)}`;
  }

  return `${fullDateFormatter.format(start)}, ${toLocalTimeInput(event.startAt)} — ${fullDateFormatter.format(end)}, ${toLocalTimeInput(event.endAt)}`;
}

/** Визуальный бейдж RSVP-статуса участника смены. */
function RsvpBadge({ status }: { status: RsvpStatus }) {
  if (status === RsvpStatus.ACCEPTED) {
    return (
      <Badge
        variant="outline"
        className="border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
      >
        {RSVP_STATUS_LABELS[status]}
      </Badge>
    );
  }
  if (status === RsvpStatus.DECLINED) {
    return <Badge variant="destructive">{RSVP_STATUS_LABELS[status]}</Badge>;
  }
  return <Badge variant="secondary">{RSVP_STATUS_LABELS[status]}</Badge>;
}

interface QuickRsvpBarProps {
  projectId: string;
  eventId: string;
  currentStatus: RsvpStatus;
  onStatusUpdated: (nextStatus: RsvpStatus) => void;
  compact?: boolean;
}

/** Панель быстрого ответа RSVP («Пойду» / «Не смогу») для участника смены. */
function QuickRsvpBar({
  projectId,
  eventId,
  currentStatus,
  onStatusUpdated,
  compact = false,
}: QuickRsvpBarProps) {
  const updateRsvp = useUpdateEventRsvp(projectId);

  const handleRsvp = (rsvpStatus: RsvpStatus) => {
    updateRsvp.mutate(
      { eventId, rsvpStatus },
      {
        onSuccess: () => {
          onStatusUpdated(rsvpStatus);
        },
      },
    );
  };

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2"
      data-testid="event-rsvp-controls"
    >
      <div className="flex items-center gap-2 text-sm">
        <span className="text-muted-foreground">Ваш ответ:</span>
        <RsvpBadge status={currentStatus} />
      </div>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          size={compact ? 'sm' : 'default'}
          variant={currentStatus === RsvpStatus.ACCEPTED ? 'default' : 'outline'}
          onClick={() => handleRsvp(RsvpStatus.ACCEPTED)}
          disabled={updateRsvp.isPending}
          data-testid="event-rsvp-accept"
        >
          <Check className="size-4" />
          Пойду
        </Button>
        <Button
          type="button"
          size={compact ? 'sm' : 'default'}
          variant={currentStatus === RsvpStatus.DECLINED ? 'destructive' : 'outline'}
          onClick={() => handleRsvp(RsvpStatus.DECLINED)}
          disabled={updateRsvp.isPending}
          data-testid="event-rsvp-decline"
        >
          <X className="size-4" />
          Не смогу
        </Button>
      </div>
    </div>
  );
}

/** Диалог создания, редактирования или просмотра съёмочной смены/события проекта. */
export function EventDialog({
  open,
  onOpenChange,
  projectId,
  isHead,
  currentUserId,
  members,
  event,
  defaultDate,
}: EventDialogProps) {
  const isReadOnly = !isHead && Boolean(event);
  const canRenderForm = isHead;
  const formKey = event
    ? `edit-${event.id}-${event.sequence}`
    : `create-${defaultDate ?? 'today'}`;
  const viewKey = event ? `view-${event.id}-${event.sequence}` : 'view-empty';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid={isReadOnly ? 'event-dialog-readonly' : 'event-dialog-editor'}
        className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
      >
        {open && isReadOnly && event && (
          <EventReadOnlyContent
            key={viewKey}
            projectId={projectId}
            event={event}
            currentUserId={currentUserId}
          />
        )}
        {open && canRenderForm && (
          <EventFormContent
            key={formKey}
            projectId={projectId}
            currentUserId={currentUserId}
            members={members}
            event={event ?? null}
            defaultDate={defaultDate}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface EventReadOnlyContentProps {
  projectId: string;
  event: ProjectEventDto;
  currentUserId?: string;
}

/** Режим просмотра смены для участника проекта (без редактирования и удаления). */
function EventReadOnlyContent({ projectId, event, currentUserId }: EventReadOnlyContentProps) {
  const myParticipant = useMemo(
    () =>
      currentUserId
        ? event.participants.find((participant) => participant.userId === currentUserId)
        : undefined,
    [currentUserId, event.participants],
  );

  const [myStatusOverride, setMyStatusOverride] = useState<RsvpStatus | null>(null);
  const effectiveMyStatus = myStatusOverride ?? myParticipant?.rsvpStatus ?? null;

  return (
    <>
      <DialogHeader>
        <div className="flex flex-wrap items-center gap-2 pr-6">
          <DialogTitle>{event.title}</DialogTitle>
          {event.allDay && <Badge variant="secondary">Весь день</Badge>}
        </div>
        <DialogDescription>
          Просмотр смены. Создавать, изменять и удалять смены может руководитель студии.
        </DialogDescription>
      </DialogHeader>

      <div className="grid gap-4">
        <dl className="grid gap-3 rounded-lg border bg-muted/30 p-3 text-sm">
          <div className="flex items-start gap-2">
            <Calendar className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div>
              <dt className="text-xs text-muted-foreground">Дата и время</dt>
              <dd className="mt-0.5 font-medium">{formatEventDateTimeSummary(event)}</dd>
            </div>
          </div>

          <div className="flex items-start gap-2">
            <MapPin className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div>
              <dt className="text-xs text-muted-foreground">Локация</dt>
              <dd className="mt-0.5">{event.location || 'Не указана'}</dd>
            </div>
          </div>

          <div className="flex items-start gap-2">
            <User className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div>
              <dt className="text-xs text-muted-foreground">Организатор</dt>
              <dd className="mt-0.5">{event.createdBy.name}</dd>
            </div>
          </div>
        </dl>

        {myParticipant && effectiveMyStatus && (
          <QuickRsvpBar
            projectId={projectId}
            eventId={event.id}
            currentStatus={effectiveMyStatus}
            onStatusUpdated={setMyStatusOverride}
          />
        )}

        <div className="grid gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Описание</span>
          {event.description ? (
            <p className="whitespace-pre-wrap rounded-lg border bg-background p-3 text-sm">
              {event.description}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">Без описания</p>
          )}
        </div>

        <div className="grid gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Users className="size-3.5" />
            <span>Участники ({event.participants.length})</span>
          </div>
          {event.participants.length > 0 ? (
            <ul className="grid gap-1.5 rounded-lg border p-2">
              {event.participants.map((participant) => {
                const status =
                  participant.userId === currentUserId && effectiveMyStatus
                    ? effectiveMyStatus
                    : participant.rsvpStatus;
                return (
                  <li
                    key={participant.userId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium">{participant.name}</p>
                      <p className="truncate text-xs text-muted-foreground">{participant.email}</p>
                    </div>
                    <RsvpBadge status={status} />
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">Участники не указаны</p>
          )}
        </div>
      </div>

      <DialogFooter className="sm:justify-between">
        <a
          href={getEventInviteUrl(projectId, event.id)}
          download
          className={buttonVariants({ variant: 'outline' })}
          data-testid="event-download-ics"
        >
          <Download className="size-4" />
          Скачать .ics
        </a>
        <DialogClose render={<Button type="button" variant="outline" />}>Закрыть</DialogClose>
      </DialogFooter>
    </>
  );
}

interface EventFormContentProps {
  projectId: string;
  currentUserId?: string;
  members: ProjectMemberDto[];
  event: ProjectEventDto | null;
  defaultDate?: string | null;
  onClose: () => void;
}

/** Форма создания и редактирования смены/события проекта (доступна только руководителю). */
function EventFormContent({
  projectId,
  currentUserId,
  members,
  event,
  defaultDate,
  onClose,
}: EventFormContentProps) {
  const createEvent = useCreateProjectEvent(projectId);
  const updateEvent = useUpdateProjectEvent(projectId);
  const deleteEvent = useDeleteProjectEvent(projectId);

  const isEdit = Boolean(event);
  const initialDate = defaultDate ?? toDateKey(new Date());

  const [title, setTitle] = useState(event ? event.title : '');
  const [allDay, setAllDay] = useState(event ? event.allDay : false);
  const [startDate, setStartDate] = useState(
    event ? toLocalDateInput(event.startAt) : initialDate,
  );
  const [startTime, setStartTime] = useState(
    event && !event.allDay ? toLocalTimeInput(event.startAt) || DEFAULT_START_TIME : DEFAULT_START_TIME,
  );
  const [endDate, setEndDate] = useState(event ? toLocalDateInput(event.endAt) : initialDate);
  const [endTime, setEndTime] = useState(
    event && !event.allDay ? toLocalTimeInput(event.endAt) || DEFAULT_END_TIME : DEFAULT_END_TIME,
  );
  const [location, setLocation] = useState(event?.location ?? '');
  const [description, setDescription] = useState(event?.description ?? '');
  const defaultParticipantIds = useMemo(() => {
    if (event) {
      return event.participants.map((participant) => participant.userId);
    }
    if (currentUserId && members.some((member) => member.user.id === currentUserId)) {
      return [currentUserId];
    }
    return [];
  }, [currentUserId, event, members]);

  const [customParticipantIds, setCustomParticipantIds] = useState<string[] | null>(null);
  const selectedParticipantIds = customParticipantIds ?? defaultParticipantIds;
  const [touched, setTouched] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [myStatusOverride, setMyStatusOverride] = useState<RsvpStatus | null>(null);

  const participantStatusMap = useMemo(() => {
    const map = new Map<string, RsvpStatus>();
    if (!event) return map;
    for (const participant of event.participants) {
      map.set(participant.userId, participant.rsvpStatus);
    }
    if (currentUserId && myStatusOverride && map.has(currentUserId)) {
      map.set(currentUserId, myStatusOverride);
    }
    return map;
  }, [currentUserId, event, myStatusOverride]);

  const myParticipantStatus =
    isEdit && currentUserId ? participantStatusMap.get(currentUserId) ?? null : null;

  const trimmedTitle = title.trim();
  const trimmedLocation = location.trim();

  const localTitleError =
    touched && trimmedTitle.length === 0
      ? 'Введите название смены'
      : touched && trimmedTitle.length > 200
        ? 'Название не должно превышать 200 символов'
        : undefined;

  const localLocationError =
    touched && trimmedLocation.length > 300
      ? 'Локация не должна превышать 300 символов'
      : undefined;

  const localDateTimeError = useMemo(() => {
    if (!touched) return undefined;
    if (!startDate || !endDate) return 'Укажите дату начала и окончания';
    if (!allDay && (!startTime || !endTime)) return 'Укажите время начала и окончания';

    const { startAt, endAt } = fromLocalInputsToIso(
      startDate,
      startTime,
      endDate,
      endTime,
      allDay,
    );
    const startMs = new Date(startAt).getTime();
    const endMs = new Date(endAt).getTime();

    if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
      return 'Проверьте корректность даты и времени';
    }

    if (allDay ? endMs < startMs : endMs <= startMs) {
      return allDay
        ? 'Дата окончания не может быть раньше даты начала'
        : 'Время окончания должно быть позже времени начала';
    }

    return undefined;
  }, [allDay, endDate, endTime, startDate, startTime, touched]);

  const activeError = isEdit ? updateEvent.error : createEvent.error;
  const { fields, common } = activeError
    ? toFieldErrors(activeError)
    : { fields: {}, common: null };

  const isSaving = createEvent.isPending || updateEvent.isPending;
  const isBusy = isSaving || deleteEvent.isPending;

  const toggleParticipant = (userId: string) => {
    setCustomParticipantIds((prev) => {
      const base = prev ?? defaultParticipantIds;
      return base.includes(userId) ? base.filter((id) => id !== userId) : [...base, userId];
    });
  };

  const handleStartDateChange = (nextDate: string) => {
    setStartDate(nextDate);
    if (nextDate && (!endDate || endDate < nextDate)) {
      setEndDate(nextDate);
    }
  };

  const handleSubmit = (formEvent: FormEvent<HTMLFormElement>) => {
    formEvent.preventDefault();
    setTouched(true);

    if (trimmedTitle.length === 0 || trimmedTitle.length > 200) return;
    if (trimmedLocation.length > 300) return;
    if (!startDate || !endDate) return;
    if (!allDay && (!startTime || !endTime)) return;

    const { startAt, endAt } = fromLocalInputsToIso(
      startDate,
      startTime,
      endDate,
      endTime,
      allDay,
    );
    const startMs = new Date(startAt).getTime();
    const endMs = new Date(endAt).getTime();
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) return;
    if (allDay ? endMs < startMs : endMs <= startMs) return;

    const trimmedDescription = description.trim();

    if (isEdit && event) {
      const dto: UpdateProjectEventDto = {
        title: trimmedTitle,
        startAt,
        endAt,
        allDay,
        location: trimmedLocation ? trimmedLocation : null,
        description: trimmedDescription ? trimmedDescription : null,
        participantIds: selectedParticipantIds,
      };

      updateEvent.mutate(
        { eventId: event.id, dto },
        {
          onSuccess: () => {
            onClose();
          },
        },
      );
      return;
    }

    const dto: CreateProjectEventDto = {
      title: trimmedTitle,
      startAt,
      endAt,
      allDay,
      ...(trimmedLocation ? { location: trimmedLocation } : {}),
      ...(trimmedDescription ? { description: trimmedDescription } : {}),
      participantIds: selectedParticipantIds,
    };

    createEvent.mutate(dto, {
      onSuccess: () => {
        onClose();
      },
    });
  };

  const handleDelete = () => {
    if (!event) return;
    deleteEvent.mutate(event.id, {
      onSuccess: () => {
        onClose();
      },
    });
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{isEdit ? 'Редактирование смены' : 'Новая смена'}</DialogTitle>
        <DialogDescription>
          {isEdit
            ? 'Измените параметры смены и состав участников. Приглашённым сотрудникам отправится обновление.'
            : 'Укажите дату, время, площадку и участников съёмочной смены.'}
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={handleSubmit} noValidate className="grid gap-4">
        {common && (
          <Alert variant="destructive">
            <AlertDescription>{common}</AlertDescription>
          </Alert>
        )}

        {isEdit && event && myParticipantStatus && (
          <QuickRsvpBar
            projectId={projectId}
            eventId={event.id}
            currentStatus={myParticipantStatus}
            onStatusUpdated={setMyStatusOverride}
            compact
          />
        )}

        <FormField
          id="event-title"
          label="Название"
          placeholder="Например, Съёмочная смена — павильон 2"
          autoFocus={!isEdit}
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          error={localTitleError ?? fields.title}
        />

        <label
          htmlFor="event-all-day"
          className="flex w-fit cursor-pointer items-center gap-2 text-sm font-medium select-none"
        >
          <input
            id="event-all-day"
            type="checkbox"
            checked={allDay}
            onChange={(e) => setAllDay(e.target.checked)}
            className="size-4 rounded border border-input accent-primary"
          />
          <span>Весь день</span>
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="event-start-date">Дата начала</Label>
            <Input
              id="event-start-date"
              name="startDate"
              type="date"
              value={startDate}
              onChange={(e) => handleStartDateChange(e.target.value)}
              aria-invalid={Boolean(localDateTimeError || fields.startAt)}
            />
          </div>

          {!allDay && (
            <div className="grid gap-1.5">
              <Label htmlFor="event-start-time" className="flex items-center gap-1">
                <Clock className="size-3.5 text-muted-foreground" />
                Время начала
              </Label>
              <Input
                id="event-start-time"
                name="startTime"
                type="time"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                aria-invalid={Boolean(localDateTimeError || fields.startAt)}
              />
            </div>
          )}

          <div className="grid gap-1.5">
            <Label htmlFor="event-end-date">Дата окончания</Label>
            <Input
              id="event-end-date"
              name="endDate"
              type="date"
              value={endDate}
              min={startDate || undefined}
              onChange={(e) => setEndDate(e.target.value)}
              aria-invalid={Boolean(localDateTimeError || fields.endAt)}
            />
          </div>

          {!allDay && (
            <div className="grid gap-1.5">
              <Label htmlFor="event-end-time" className="flex items-center gap-1">
                <Clock className="size-3.5 text-muted-foreground" />
                Время окончания
              </Label>
              <Input
                id="event-end-time"
                name="endTime"
                type="time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                aria-invalid={Boolean(localDateTimeError || fields.endAt)}
              />
            </div>
          )}
        </div>

        {(localDateTimeError || fields.startAt || fields.endAt) && (
          <p className="text-sm text-destructive">
            {localDateTimeError ?? fields.startAt ?? fields.endAt}
          </p>
        )}

        <FormField
          id="event-location"
          label="Локация / адрес"
          placeholder="Например, ул. Правды, 24, студия А"
          maxLength={300}
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          error={localLocationError ?? fields.location}
        />

        <div className="grid gap-1.5">
          <Label htmlFor="event-description">Описание</Label>
          <Textarea
            id="event-description"
            name="description"
            placeholder="Вызывной лист, список техники, контакты площадки"
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            aria-invalid={Boolean(fields.description)}
          />
          {fields.description && (
            <p className="text-sm text-destructive">{fields.description}</p>
          )}
        </div>

        <div className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <Label>Участники смены</Label>
            <span className="text-xs text-muted-foreground">
              Выбрано: {selectedParticipantIds.length}
            </span>
          </div>
          {members.length > 0 ? (
            <div className="grid max-h-44 gap-1 overflow-y-auto rounded-lg border p-2">
              {members.map((member) => {
                const checked = selectedParticipantIds.includes(member.user.id);
                const rsvpStatus = isEdit ? participantStatusMap.get(member.user.id) : undefined;
                return (
                  <label
                    key={member.user.id}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/50"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleParticipant(member.user.id)}
                        className="size-4 shrink-0 rounded border border-input accent-primary"
                      />
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{member.user.name}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {member.user.email}
                        </span>
                      </span>
                    </span>
                    {rsvpStatus && <RsvpBadge status={rsvpStatus} />}
                  </label>
                );
              })}
            </div>
          ) : (
            <p className="rounded-lg border bg-muted/20 px-3 py-2 text-sm text-muted-foreground">
              В проекте пока нет подключённых участников.
            </p>
          )}
          {fields.participantIds && (
            <p className="text-sm text-destructive">{fields.participantIds}</p>
          )}
        </div>

        {isEdit && event && confirmingDelete && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2">
            <span className="text-sm font-medium text-destructive">Удалить смену?</span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirmingDelete(false)}
                disabled={deleteEvent.isPending}
              >
                Отмена
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={handleDelete}
                disabled={deleteEvent.isPending}
                data-testid="event-confirm-delete"
              >
                {deleteEvent.isPending ? 'Удаляем…' : 'Подтвердить'}
              </Button>
            </div>
          </div>
        )}

        <DialogFooter className={isEdit ? 'sm:justify-between' : undefined}>
          {isEdit && event ? (
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={getEventInviteUrl(projectId, event.id)}
                download
                className={buttonVariants({ variant: 'outline' })}
                data-testid="event-download-ics"
              >
                <Download className="size-4" />
                Скачать .ics
              </a>
              <Button
                type="button"
                variant="destructive"
                onClick={() => setConfirmingDelete(true)}
                disabled={isBusy || confirmingDelete}
                data-testid="event-delete-trigger"
              >
                <Trash2 className="size-4" />
                Удалить
              </Button>
            </div>
          ) : null}

          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            {!isEdit && (
              <DialogClose render={<Button type="button" variant="outline" disabled={isBusy} />}>
                Отмена
              </DialogClose>
            )}
            <Button type="submit" disabled={isBusy} data-testid="event-submit">
              {isSaving
                ? isEdit
                  ? 'Сохраняем…'
                  : 'Создаём…'
                : isEdit
                  ? 'Сохранить'
                  : 'Создать смену'}
            </Button>
          </div>
        </DialogFooter>
      </form>
    </>
  );
}
