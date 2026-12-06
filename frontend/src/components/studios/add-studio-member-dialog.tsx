'use client';

import { UserPlus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import { StudioRole } from '@hlopushka/shared';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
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

import { FormField } from '@/components/auth/form-field';
import { toFieldErrors } from '@/features/auth/field-errors';
import { useAddStudioMember } from '@/features/studios/use-studio-members';
import { ApiRequestError } from '@/lib/api-client';

interface AddStudioMemberDialogProps {
  studioId: string;
  triggerLabel?: string;
}

const ROLE_LABELS: Record<StudioRole, string> = {
  [StudioRole.MEMBER]: 'Сотрудник',
  [StudioRole.HEAD]: 'Руководитель',
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Диалог добавления зарегистрированного пользователя в студию по email (FR-008). */
export function AddStudioMemberDialog({
  studioId,
  triggerLabel = 'Добавить сотрудника',
}: AddStudioMemberDialogProps) {
  const addMember = useAddStudioMember(studioId);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<StudioRole>(StudioRole.MEMBER);
  const [touched, setTouched] = useState(false);

  const trimmedEmail = email.trim();
  const localEmailError =
    touched && trimmedEmail.length === 0
      ? 'Введите email сотрудника'
      : touched && !EMAIL_PATTERN.test(trimmedEmail)
        ? 'Введите корректный email'
        : undefined;

  const { fields, common } = addMember.error
    ? toFieldErrors(addMember.error)
    : { fields: {}, common: null };

  const domainEmailError =
    addMember.error instanceof ApiRequestError &&
    (addMember.error.code === 'USER_NOT_FOUND' ||
      addMember.error.code === 'MEMBER_ALREADY_EXISTS')
      ? addMember.error.message
      : undefined;

  const emailError = localEmailError ?? domainEmailError ?? fields.email;
  const commonError = domainEmailError ? null : common;

  const resetForm = () => {
    setEmail('');
    setRole(StudioRole.MEMBER);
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
    if (trimmedEmail.length === 0 || !EMAIL_PATTERN.test(trimmedEmail)) return;

    addMember.mutate(
      { email: trimmedEmail, role },
      {
        onSuccess: (member) => {
          toast.success(`Сотрудник ${member.user.name} добавлен в студию`);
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
            {triggerLabel}
          </Button>
        }
      />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Добавить сотрудника</DialogTitle>
          <DialogDescription>
            Укажите email зарегистрированного пользователя и его роль в студии.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} noValidate className="grid gap-4">
          {commonError && (
            <Alert variant="destructive">
              <AlertDescription>{commonError}</AlertDescription>
            </Alert>
          )}
          <FormField
            id="studio-member-email"
            label="Email"
            type="email"
            placeholder="colleague@studio.ru"
            autoComplete="email"
            autoFocus
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              if (addMember.error) addMember.reset();
            }}
            error={emailError}
          />
          <div className="grid gap-1.5">
            <Label htmlFor="studio-member-role">Роль в студии</Label>
            <Select
              value={role}
              items={ROLE_LABELS}
              onValueChange={(nextValue) => {
                if (nextValue === StudioRole.MEMBER || nextValue === StudioRole.HEAD) {
                  setRole(nextValue);
                  if (addMember.error) addMember.reset();
                }
              }}
            >
              <SelectTrigger
                id="studio-member-role"
                className="w-full"
                aria-invalid={Boolean(fields.role)}
              >
                <SelectValue>{ROLE_LABELS[role]}</SelectValue>
              </SelectTrigger>
              <SelectContent align="start">
                <SelectItem value={StudioRole.MEMBER}>
                  {ROLE_LABELS[StudioRole.MEMBER]}
                </SelectItem>
                <SelectItem value={StudioRole.HEAD}>{ROLE_LABELS[StudioRole.HEAD]}</SelectItem>
              </SelectContent>
            </Select>
            {fields.role && <p className="text-sm text-destructive">{fields.role}</p>}
          </div>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>Отмена</DialogClose>
            <Button type="submit" disabled={addMember.isPending}>
              {addMember.isPending ? 'Добавляем…' : 'Добавить'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
