'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

import { useStudios } from '@/features/studios/use-studios';
import { ApiRequestError } from '@/lib/api-client';

/**
 * Точка входа после авторизации: перенаправляет в последнюю (или первую) студию
 * либо на экран «Создать студию», если пользователь ни в одной не состоит (FR-006).
 */
export default function ProjectsRedirectPage() {
  const { data: studios, isPending, error, refetch } = useStudios();
  const router = useRouter();

  useEffect(() => {
    if (!studios) return;
    if (studios.length === 0) {
      router.replace('/studios/new');
      return;
    }
    let preferredId: string | null = null;
    try {
      preferredId = window.sessionStorage.getItem('hlopushka:lastStudioId');
    } catch {
      preferredId = null;
    }
    const target = studios.find((studio) => studio.id === preferredId) ?? studios[0];
    router.replace(`/studios/${target.id}/projects`);
  }, [studios, router]);

  if (error) {
    return (
      <div className="mx-auto max-w-lg space-y-4">
        <Alert variant="destructive">
          <AlertTitle>Не удалось загрузить студии</AlertTitle>
          <AlertDescription>
            {error instanceof ApiRequestError
              ? error.message
              : 'Проверьте соединение с сервером и попробуйте ещё раз.'}
          </AlertDescription>
        </Alert>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          Повторить
        </Button>
      </div>
    );
  }

  if (isPending || studios) {
    return <p className="text-sm text-muted-foreground">Загрузка студий…</p>;
  }

  return null;
}
