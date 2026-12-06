'use client';

import { Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';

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
import { Textarea } from '@/components/ui/textarea';

import { FormField } from '@/components/auth/form-field';
import { toFieldErrors } from '@/features/auth/field-errors';
import { useCreateProject } from '@/features/projects/use-projects';

interface CreateProjectDialogProps {
  studioId: string;
  triggerLabel?: string;
}

/** Диалог создания проекта в студии (доступен только руководителю, FR-009). */
export function CreateProjectDialog({
  studioId,
  triggerLabel = 'Создать проект',
}: CreateProjectDialogProps) {
  const createProject = useCreateProject(studioId);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [touched, setTouched] = useState(false);

  const trimmedTitle = title.trim();
  const localTitleError =
    touched && trimmedTitle.length === 0
      ? 'Введите название проекта'
      : touched && trimmedTitle.length > 200
        ? 'Название не должно превышать 200 символов'
        : undefined;

  const { fields, common } = createProject.error
    ? toFieldErrors(createProject.error)
    : { fields: {}, common: null };

  const resetForm = () => {
    setTitle('');
    setDescription('');
    setDueDate('');
    setTouched(false);
    createProject.reset();
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) resetForm();
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTouched(true);
    if (trimmedTitle.length === 0 || trimmedTitle.length > 200) return;

    const trimmedDescription = description.trim();
    createProject.mutate(
      {
        title: trimmedTitle,
        ...(trimmedDescription ? { description: trimmedDescription } : {}),
        ...(dueDate ? { dueDate } : {}),
      },
      {
        onSuccess: (project) => {
          toast.success(`Проект «${project.title}» создан`);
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
            <Plus className="size-4" />
            {triggerLabel}
          </Button>
        }
      />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Новый проект</DialogTitle>
          <DialogDescription>
            Укажите название проекта. Описание и дату сдачи можно добавить позже.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} noValidate className="grid gap-4">
          {common && (
            <Alert variant="destructive">
              <AlertDescription>{common}</AlertDescription>
            </Alert>
          )}
          <FormField
            id="project-title"
            label="Название"
            placeholder="Например, Клип"
            autoFocus
            maxLength={200}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            error={localTitleError ?? fields.title}
          />
          <div className="grid gap-1.5">
            <Label htmlFor="project-description">Описание</Label>
            <Textarea
              id="project-description"
              name="description"
              placeholder="Краткое описание видеопродакшна"
              rows={3}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              aria-invalid={Boolean(fields.description)}
            />
            {fields.description && (
              <p className="text-sm text-destructive">{fields.description}</p>
            )}
          </div>
          <FormField
            id="project-due-date"
            label="Дата сдачи"
            type="date"
            value={dueDate}
            onChange={(event) => setDueDate(event.target.value)}
            error={fields.dueDate}
          />
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>Отмена</DialogClose>
            <Button type="submit" disabled={createProject.isPending}>
              {createProject.isPending ? 'Создаём…' : 'Создать'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
