'use client';

import { UserPlus } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

import { toFieldErrors } from '@/features/auth/field-errors';
import { useAddProjectMember } from '@/features/projects/use-project-members';
import { useStudioMembers } from '@/features/studios/use-studio-members';
import { ApiRequestError } from '@/lib/api-client';

interface AddProjectMemberDialogProps {
  projectId: string;
  studioId: string;
  connectedUserIds: string[];
}

/** Диалог подключения сотрудника студии к проекту (доступен только руководителю, FR-009). */
export function AddProjectMemberDialog({
  projectId,
  studioId,
  connectedUserIds,
}: AddProjectMemberDialogProps) {
  const studioMembersQuery = useStudioMembers(studioId);
  const addMember = useAddProjectMember(projectId);

  const [open, setOpen] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  const availableMembers = useMemo(() => {
    const members = studioMembersQuery.data ?? [];
    const connectedSet = new Set(connectedUserIds);
    return members.filter((member) => !connectedSet.has(member.user.id));
  }, [studioMembersQuery.data, connectedUserIds]);

  const selectedMember = useMemo(
    () => availableMembers.find((member) => member.user.id === selectedUserId) ?? null,
    [availableMembers, selectedUserId],
  );

  const effectiveUserId = selectedMember ? selectedMember.user.id : null;
  const selectedLabel = selectedMember
    ? `${selectedMember.user.name} (${selectedMember.user.email})`
    : null;

  const localError = touched && !effectiveUserId ? 'Выберите сотрудника студии' : undefined;

  const { fields, common } = addMember.error
    ? toFieldErrors(addMember.error)
    : { fields: {}, common: null };

  const selectError = localError ?? fields.userId;

  const resetForm = () => {
    setSelectedUserId(null);
    setTouched(false);
    addMember.reset();
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) resetForm();
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTouched(true);
    if (!effectiveUserId) return;

    addMember.mutate(
      { userId: effectiveUserId },
      {
        onSuccess: (member) => {
          toast.success(`Сотрудник «${member.user.name}» подключён к проекту`);
          handleOpenChange(false);
        },
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger
        render={
          <Button size="default">
            <UserPlus className="size-4" />
            Подключить сотрудника
          </Button>
        }
      />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Подключить сотрудника</DialogTitle>
          <DialogDescription>
            Выберите сотрудника студии, чтобы открыть ему доступ к проекту и задачам.
          </DialogDescription>
        </DialogHeader>

        {studioMembersQuery.isPending ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">Загружаем сотрудников студии…</p>
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" />}>Отмена</DialogClose>
            </DialogFooter>
          </div>
        ) : studioMembersQuery.error ? (
          <div className="space-y-4">
            <Alert variant="destructive">
              <AlertDescription>
                {studioMembersQuery.error instanceof ApiRequestError
                  ? studioMembersQuery.error.message
                  : 'Не удалось загрузить сотрудников студии.'}
              </AlertDescription>
            </Alert>
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" />}>Закрыть</DialogClose>
            </DialogFooter>
          </div>
        ) : availableMembers.length === 0 ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Все сотрудники студии уже подключены к этому проекту. Чтобы добавить нового человека,
              сначала добавьте его в студию.
            </p>
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" />}>Закрыть</DialogClose>
              <Link
                href={`/studios/${studioId}/members`}
                className={buttonVariants({ variant: 'default' })}
                onClick={() => handleOpenChange(false)}
              >
                Сотрудники студии
              </Link>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="grid gap-4">
            {common && (
              <Alert variant="destructive">
                <AlertDescription>{common}</AlertDescription>
              </Alert>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor="project-member-select">Сотрудник студии</Label>
              <Select
                value={effectiveUserId}
                onValueChange={(nextValue) => {
                  setSelectedUserId(nextValue);
                  setTouched(false);
                }}
              >
                <SelectTrigger
                  id="project-member-select"
                  className="w-full"
                  aria-invalid={Boolean(selectError)}
                >
                  <SelectValue>{selectedLabel ?? 'Выберите сотрудника'}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {availableMembers.map((member) => (
                    <SelectItem key={member.user.id} value={member.user.id}>
                      <span className="font-medium">{member.user.name}</span>
                      <span className="text-muted-foreground">{member.user.email}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {selectError && <p className="text-sm text-destructive">{selectError}</p>}
            </div>
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" />}>Отмена</DialogClose>
              <Button type="submit" disabled={addMember.isPending}>
                {addMember.isPending ? 'Подключаем…' : 'Подключить'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
