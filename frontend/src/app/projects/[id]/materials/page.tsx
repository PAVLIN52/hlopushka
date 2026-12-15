'use client';

import {
  Archive,
  ArchiveRestore,
  ArrowRight,
  CheckCircle2,
  Clock,
  Cloud,
  FolderOpen,
  HardDrive,
  Inbox,
  KanbanSquare,
  Plus,
  Trash2,
  User,
} from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMemo, useState } from 'react';

import {
  INBOX_SOURCE_LABELS,
  INBOX_STATUS_LABELS,
  InboxStatus,
  type InboxItemDto,
} from '@hlopushka/shared';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';

import { AttachmentList } from '@/components/materials/attachment-list';
import { ConvertToTaskDialog } from '@/components/materials/convert-to-task-dialog';
import { CreateMaterialDialog } from '@/components/materials/create-material-dialog';
import { useProjectAttachments } from '@/features/materials/use-attachments';
import {
  useDeleteInboxItem,
  useProjectInbox,
  useUpdateInboxItem,
} from '@/features/materials/use-inbox';
import { useStudioStorageStatus } from '@/features/materials/use-storage';
import { usePermissions } from '@/features/projects/use-permissions';
import { useProjectMembers } from '@/features/projects/use-project-members';
import { useProject } from '@/features/projects/use-projects';
import { ApiRequestError } from '@/lib/api-client';

type StatusFilter = 'ALL' | InboxStatus;

const STATUS_FILTERS: readonly { value: StatusFilter; label: string }[] = [
  { value: 'ALL', label: 'Все' },
  { value: InboxStatus.NEW, label: 'Новые' },
  { value: InboxStatus.FILED, label: 'В материалах' },
  { value: InboxStatus.CONVERTED, label: 'В задаче' },
  { value: InboxStatus.ARCHIVED, label: 'Архив' },
];

function getStatusBadgeVariant(
  status: InboxStatus,
): 'default' | 'secondary' | 'outline' {
  switch (status) {
    case InboxStatus.NEW:
      return 'default';
    case InboxStatus.CONVERTED:
      return 'outline';
    case InboxStatus.FILED:
    case InboxStatus.ARCHIVED:
    default:
      return 'secondary';
  }
}

function formatCreatedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** Страница «Пачка» материалов и отдельных файлов проекта. */
export default function ProjectMaterialsPage() {
  const params = useParams<{ id: string }>();
  const projectId = typeof params.id === 'string' ? params.id : '';

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [convertItem, setConvertItem] = useState<InboxItemDto | null>(null);

  const projectQuery = useProject(projectId);
  const { canManage } = usePermissions(projectQuery.data?.myRole);

  const enabledProjectId = projectQuery.data ? projectId : undefined;
  const membersQuery = useProjectMembers(enabledProjectId);
  const inboxQuery = useProjectInbox(
    enabledProjectId,
    statusFilter === 'ALL' ? undefined : statusFilter,
  );
  const attachmentsQuery = useProjectAttachments(enabledProjectId);
  const storageQuery = useStudioStorageStatus(projectQuery.data?.studioId);

  const updateInboxItem = useUpdateInboxItem(projectId);
  const deleteInboxItem = useDeleteInboxItem(projectId);

  const standaloneAttachments = useMemo(
    () =>
      (attachmentsQuery.data ?? []).filter(
        (attachment) => attachment.inboxItemId === null && attachment.taskId === null,
      ),
    [attachmentsQuery.data],
  );

  if (!projectQuery.data) return null;

  const project = projectQuery.data;
  const items = inboxQuery.data ?? [];

  const handleToggleArchive = (item: InboxItemDto) => {
    const nextStatus =
      item.status === InboxStatus.ARCHIVED ? InboxStatus.FILED : InboxStatus.ARCHIVED;
    updateInboxItem.mutate({
      itemId: item.id,
      dto: { status: nextStatus },
    });
  };

  const handleDeleteItem = (item: InboxItemDto) => {
    deleteInboxItem.mutate(item.id);
  };

  const handleConvertDialogOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setConvertItem(null);
    }
  };

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold tracking-tight">
              Материалы проекта («Пачка»)
            </h2>
            <p className="text-sm text-muted-foreground">
              Брифы, правки, референсы и рабочие файлы, которые можно превратить в задачи на доске.
            </p>
          </div>
          <Button type="button" onClick={() => setCreateDialogOpen(true)}>
            <Plus className="size-4" />
            Добавить материал
          </Button>
        </div>

        {storageQuery.data && (
          <div
            data-testid="materials-storage-banner"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3.5 py-2.5 text-sm"
          >
            <div className="flex flex-wrap items-center gap-2">
              {storageQuery.data.connected ? (
                <>
                  <CheckCircle2 className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span className="font-medium text-foreground">Google Диск подключён</span>
                  {storageQuery.data.accountEmail && (
                    <span className="text-muted-foreground">
                      ({storageQuery.data.accountEmail})
                    </span>
                  )}
                </>
              ) : (
                <>
                  <HardDrive className="size-4 shrink-0 text-muted-foreground" />
                  <span className="font-medium text-foreground">
                    Хранилище: локальный режим
                  </span>
                  <span className="text-muted-foreground">
                    — файлы сохраняются локально, пока не подключён Google Диск студии.
                  </span>
                </>
              )}
            </div>
            {canManage && (
              <Link
                href={`/studios/${project.studioId}/integrations`}
                className={buttonVariants({
                  variant: storageQuery.data.connected ? 'ghost' : 'outline',
                  size: 'sm',
                })}
              >
                <Cloud className="size-3.5" />
                {storageQuery.data.connected ? 'Настройки диска' : 'Подключить Google Диск'}
                <ArrowRight className="size-3.5" />
              </Link>
            )}
          </div>
        )}

        <div
          role="group"
          aria-label="Фильтр материалов по статусу"
          className="flex flex-wrap items-center gap-1.5"
        >
          {STATUS_FILTERS.map((filter) => {
            const isActive = statusFilter === filter.value;
            return (
              <Button
                key={filter.value}
                type="button"
                size="sm"
                variant={isActive ? 'default' : 'outline'}
                aria-pressed={isActive}
                onClick={() => setStatusFilter(filter.value)}
              >
                {filter.label}
              </Button>
            );
          })}
        </div>

        {inboxQuery.isPending ? (
          <div className="space-y-3">
            {[0, 1].map((item) => (
              <div key={item} className="h-44 animate-pulse rounded-xl bg-muted" />
            ))}
          </div>
        ) : inboxQuery.error ? (
          <Alert variant="destructive">
            <AlertTitle>Не удалось загрузить материалы</AlertTitle>
            <AlertDescription>
              {inboxQuery.error instanceof ApiRequestError
                ? inboxQuery.error.message
                : 'Проверьте соединение с сервером и попробуйте ещё раз.'}
            </AlertDescription>
          </Alert>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed bg-muted/20 px-6 py-12 text-center">
            <Inbox className="size-8 text-muted-foreground" />
            <div className="space-y-1">
              <p className="text-sm font-medium">Материалов пока нет</p>
              <p className="text-sm text-muted-foreground">
                {statusFilter === 'ALL'
                  ? 'Добавьте бриф, заметку, ссылку или файл в «Пачку» проекта.'
                  : 'В выбранном статусе нет материалов. Попробуйте переключить фильтр.'}
              </p>
            </div>
            {statusFilter === 'ALL' && (
              <Button type="button" variant="outline" size="sm" onClick={() => setCreateDialogOpen(true)}>
                <Plus className="size-4" />
                Добавить материал
              </Button>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {items.map((item) => {
              const isArchived = item.status === InboxStatus.ARCHIVED;
              const canConvert =
                canManage && !item.taskId && item.status !== InboxStatus.CONVERTED;
              const isMutatingThisItem =
                (updateInboxItem.isPending && updateInboxItem.variables?.itemId === item.id) ||
                (deleteInboxItem.isPending && deleteInboxItem.variables === item.id);

              return (
                <Card key={item.id} data-testid={`material-card-${item.id}`}>
                  <CardHeader className="space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <CardTitle className="text-base">{item.title}</CardTitle>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant={getStatusBadgeVariant(item.status)}>
                          {INBOX_STATUS_LABELS[item.status]}
                        </Badge>
                        <Badge variant="outline">
                          {INBOX_SOURCE_LABELS[item.source]}
                        </Badge>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      {item.sender && (
                        <span className="inline-flex items-center gap-1">
                          <User className="size-3.5" />
                          Отправитель: {item.sender}
                        </span>
                      )}
                      {item.createdBy && (
                        <span>Добавил: {item.createdBy.name}</span>
                      )}
                      <span className="inline-flex items-center gap-1">
                        <Clock className="size-3.5" />
                        {formatCreatedAt(item.createdAt)}
                      </span>
                    </div>
                  </CardHeader>

                  <CardContent className="space-y-4">
                    {item.summary && (
                      <p className="text-sm font-medium text-foreground/90">{item.summary}</p>
                    )}

                    {item.rawText && (
                      <p className="whitespace-pre-wrap rounded-lg bg-muted/40 p-3 text-sm text-muted-foreground">
                        {item.rawText}
                      </p>
                    )}

                    <AttachmentList
                      projectId={project.id}
                      inboxItemId={item.id}
                      attachments={item.attachments}
                      canUpload={true}
                      canDelete={canManage}
                      compact
                    />
                  </CardContent>

                  {(item.taskId || canManage) && (
                    <CardFooter className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {item.taskId && (
                          <Link
                            href={`/projects/${project.id}/board`}
                            className={buttonVariants({ variant: 'outline', size: 'sm' })}
                          >
                            <KanbanSquare className="size-3.5" />
                            Открыть на доске
                          </Link>
                        )}
                        {canConvert && (
                          <Button
                            type="button"
                            size="sm"
                            disabled={isMutatingThisItem}
                            onClick={() => setConvertItem(item)}
                          >
                            В задачу
                            <ArrowRight className="size-3.5" />
                          </Button>
                        )}
                      </div>

                      {canManage && (
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={isMutatingThisItem}
                            onClick={() => handleToggleArchive(item)}
                          >
                            {isArchived ? (
                              <>
                                <ArchiveRestore className="size-3.5" />
                                Вернуть
                              </>
                            ) : (
                              <>
                                <Archive className="size-3.5" />
                                В архив
                              </>
                            )}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={isMutatingThisItem}
                            onClick={() => handleDeleteItem(item)}
                          >
                            <Trash2 className="size-3.5" />
                            Удалить
                          </Button>
                        </div>
                      )}
                    </CardFooter>
                  )}
                </Card>
              );
            })}
          </div>
        )}
      </section>

      <section className="space-y-3 border-t pt-6">
        <div className="flex items-center gap-2">
          <FolderOpen className="size-5 text-muted-foreground" />
          <div>
            <h3 className="text-base font-semibold tracking-tight">Отдельные файлы проекта</h3>
            <p className="text-sm text-muted-foreground">
              Файлы и внешние ссылки проекта, не привязанные к конкретной задаче или материалу.
            </p>
          </div>
        </div>

        {attachmentsQuery.isPending ? (
          <div className="h-28 animate-pulse rounded-xl bg-muted" />
        ) : attachmentsQuery.error ? (
          <Alert variant="destructive">
            <AlertTitle>Не удалось загрузить файлы проекта</AlertTitle>
            <AlertDescription>
              {attachmentsQuery.error instanceof ApiRequestError
                ? attachmentsQuery.error.message
                : 'Проверьте соединение с сервером и попробуйте ещё раз.'}
            </AlertDescription>
          </Alert>
        ) : (
          <Card>
            <CardContent>
              <AttachmentList
                projectId={project.id}
                attachments={standaloneAttachments}
                canUpload={true}
                canDelete={canManage}
              />
            </CardContent>
          </Card>
        )}
      </section>

      <CreateMaterialDialog
        projectId={project.id}
        open={createDialogOpen}
        onOpenChange={setCreateDialogOpen}
      />

      <ConvertToTaskDialog
        projectId={project.id}
        item={convertItem}
        open={convertItem !== null}
        onOpenChange={handleConvertDialogOpenChange}
        members={membersQuery.data ?? []}
      />
    </div>
  );
}
