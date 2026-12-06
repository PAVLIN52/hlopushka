'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';

import { FormField } from '@/components/auth/form-field';
import { toFieldErrors } from '@/features/auth/field-errors';
import { useCreateStudio } from '@/features/studios/use-studios';

interface CreateStudioFormProps {
  hasStudios: boolean;
  userEmail?: string;
}

/** Форма создания студии (US1, US2-1, FR-006). */
export function CreateStudioForm({ hasStudios, userEmail }: CreateStudioFormProps) {
  const createStudio = useCreateStudio();
  const router = useRouter();
  const [name, setName] = useState('');
  const [touched, setTouched] = useState(false);

  const trimmed = name.trim();
  const localError =
    touched && trimmed.length === 0
      ? 'Введите название студии'
      : touched && trimmed.length > 100
        ? 'Название не должно превышать 100 символов'
        : undefined;

  const { fields, common } = createStudio.error
    ? toFieldErrors(createStudio.error)
    : { fields: {}, common: null };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTouched(true);
    if (trimmed.length === 0 || trimmed.length > 100) return;

    createStudio.mutate(
      { name: trimmed },
      {
        onSuccess: (studio) => {
          try {
            window.sessionStorage.setItem('hlopushka:lastStudioId', studio.id);
          } catch {
            // Игнорируем недоступность sessionStorage.
          }
          toast.success(`Студия «${studio.name}» создана`);
          router.push(`/studios/${studio.id}/projects`);
        },
      },
    );
  };

  return (
    <Card className="mx-auto w-full max-w-md">
      <CardHeader>
        <CardTitle className="text-xl">Создать студию</CardTitle>
        <CardDescription>
          {hasStudios
            ? 'Создайте ещё одну студию для отдельной команды и проектов.'
            : 'У вас пока нет студии. Создайте свою — вы станете её руководителем и сможете добавлять сотрудников и проекты.'}
        </CardDescription>
      </CardHeader>
      <form onSubmit={handleSubmit} noValidate>
        <CardContent className="grid gap-4 pb-4">
          {!hasStudios && (
            <Alert>
              <AlertDescription>
                Вас также может добавить руководитель существующей студии по вашему email
                {userEmail ? (
                  <>
                    :{' '}
                    <span className="font-medium text-foreground">{userEmail}</span>
                  </>
                ) : (
                  '.'
                )}
              </AlertDescription>
            </Alert>
          )}
          {common && (
            <Alert variant="destructive">
              <AlertDescription>{common}</AlertDescription>
            </Alert>
          )}
          <FormField
            id="name"
            label="Название студии"
            placeholder="Например, Кадр"
            autoFocus
            maxLength={100}
            value={name}
            onChange={(event) => setName(event.target.value)}
            error={localError ?? fields.name}
          />
        </CardContent>
        <CardFooter className="flex flex-wrap items-center justify-between gap-2">
          {hasStudios ? (
            <Link
              href="/projects"
              className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              Вернуться к проектам
            </Link>
          ) : (
            <span />
          )}
          <Button type="submit" disabled={createStudio.isPending}>
            {createStudio.isPending ? 'Создаём…' : 'Создать студию'}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
