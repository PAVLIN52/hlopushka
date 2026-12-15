'use client';

import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  Cloud,
  FolderKanban,
  FolderTree,
  HardDrive,
  Plug,
  Unplug,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { Suspense, useEffect } from 'react';

import { StorageProvider } from '@hlopushka/shared';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';

import { TelegramStudioCard } from '@/components/integrations/telegram-studio-card';
import { TelegramUserCard } from '@/components/integrations/telegram-user-card';
import {
  useConnectGoogleDrive,
  useDisconnectStudioStorage,
  useStudioStorageStatus,
} from '@/features/materials/use-storage';
import { usePermissions } from '@/features/projects/use-permissions';
import { useStudio } from '@/features/studios/use-studios';
import { ApiRequestError } from '@/lib/api-client';

function formatConnectedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** Баннер результата OAuth2-редиректа Google Диска (`?google=connected|error`). */
function GoogleOAuthAlert() {
  const searchParams = useSearchParams();
  const googleStatus = searchParams.get('google');

  if (googleStatus === 'connected') {
    return (
      <Alert className="border-emerald-500/40 bg-emerald-500/10 text-emerald-950 dark:text-emerald-100 [&>svg]:text-emerald-600 dark:[&>svg]:text-emerald-400">
        <CheckCircle2 className="size-4" />
        <AlertTitle>Google Диск успешно подключён</AlertTitle>
        <AlertDescription className="text-emerald-900/90 dark:text-emerald-100/90">
          Новые файлы проектов и материалов будут сохраняться в папку «Хлопушка» на подключённом
          Google Диске студии.
        </AlertDescription>
      </Alert>
    );
  }

  if (googleStatus === 'error') {
    return (
      <Alert variant="destructive">
        <AlertCircle className="size-4" />
        <AlertTitle>Не удалось подключить Google Диск</AlertTitle>
        <AlertDescription>
          Авторизация в Google не завершилась. Проверьте настройки OAuth2 и попробуйте ещё раз.
        </AlertDescription>
      </Alert>
    );
  }

  return null;
}

/** Страница интеграций и облачного хранилища студии. */
export default function StudioIntegrationsPage() {
  const params = useParams<{ studioId: string }>();
  const studioId = typeof params.studioId === 'string' ? params.studioId : '';

  const studioQuery = useStudio(studioId);
  const { isHead, canManage } = usePermissions(studioQuery.data?.myRole);
  const storageQuery = useStudioStorageStatus(studioQuery.data ? studioId : undefined);
  const connectGoogleDrive = useConnectGoogleDrive(studioId);
  const disconnectStorage = useDisconnectStudioStorage(studioId);

  useEffect(() => {
    if (!studioQuery.data) return;
    try {
      window.sessionStorage.setItem('hlopushka:lastStudioId', studioQuery.data.id);
    } catch {
      // Игнорируем недоступность sessionStorage.
    }
  }, [studioQuery.data]);

  if (studioQuery.isPending) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-56 animate-pulse rounded-md bg-muted" />
        <div className="h-56 animate-pulse rounded-xl bg-muted" />
      </div>
    );
  }

  if (studioQuery.error) {
    const isForbidden =
      studioQuery.error instanceof ApiRequestError && studioQuery.error.status === 403;
    const isNotFound =
      studioQuery.error instanceof ApiRequestError && studioQuery.error.status === 404;
    const title = isForbidden
      ? 'Нет доступа к студии'
      : isNotFound
        ? 'Студия не найдена'
        : 'Не удалось загрузить студию';
    const message =
      studioQuery.error instanceof ApiRequestError
        ? studioQuery.error.message
        : 'Проверьте соединение с сервером и попробуйте ещё раз.';

    return (
      <div className="mx-auto max-w-lg space-y-4">
        <Alert variant="destructive">
          <AlertTitle>{title}</AlertTitle>
          <AlertDescription>{message}</AlertDescription>
        </Alert>
        <Link href="/projects" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
          Вернуться к моим студиям
        </Link>
      </div>
    );
  }

  const studio = studioQuery.data;
  const status = storageQuery.data;
  const isGoogleConnected =
    Boolean(status?.connected) && status?.provider === StorageProvider.GOOGLE_DRIVE;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight">{studio.name}</h1>
            <Badge variant={isHead ? 'default' : 'secondary'}>
              {isHead ? 'Руководитель' : 'Сотрудник'}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {isHead
              ? 'Настройка Google Диска, Telegram-бота и ИИ-анализа Gemini для студии'
              : 'Статус Google Диска, привязка личного Telegram и ИИ-анализа Gemini'}
          </p>
        </div>
      </div>

      <nav aria-label="Разделы студии" className="flex items-center gap-1 border-b">
        <Link
          href={`/studios/${studio.id}/projects`}
          className="inline-flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <FolderKanban className="size-4" />
          Проекты
        </Link>
        <Link
          href={`/studios/${studio.id}/calendar`}
          className="inline-flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <CalendarDays className="size-4" />
          Календарь
        </Link>
        <Link
          href={`/studios/${studio.id}/members`}
          className="inline-flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <Users className="size-4" />
          Сотрудники
        </Link>
        <Link
          href={`/studios/${studio.id}/integrations`}
          aria-current="page"
          className="inline-flex items-center gap-1.5 border-b-2 border-primary px-3 py-2 text-sm font-medium text-foreground"
        >
          <Plug className="size-4" />
          Интеграции
        </Link>
      </nav>

      <Suspense fallback={null}>
        <GoogleOAuthAlert />
      </Suspense>

      <div className="max-w-5xl space-y-6">
        {storageQuery.isPending ? (
          <div className="h-56 animate-pulse rounded-xl bg-muted" />
        ) : storageQuery.error ? (
          <Alert variant="destructive">
            <AlertTitle>Не удалось загрузить статус хранилища</AlertTitle>
            <AlertDescription>
              {storageQuery.error instanceof ApiRequestError
                ? storageQuery.error.message
                : 'Проверьте соединение с сервером и попробуйте ещё раз.'}
            </AlertDescription>
          </Alert>
        ) : status ? (
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                {isGoogleConnected ? (
                  <Cloud className="size-5 text-primary" />
                ) : (
                  <HardDrive className="size-5 text-muted-foreground" />
                )}
                <CardTitle>Google Диск</CardTitle>
              </div>
              <CardDescription>
                Хранение рабочих файлов проектов, материалов «Пачки» и вложений задач в облаке студии.
              </CardDescription>
              <CardAction>
                {isGoogleConnected ? (
                  <Badge variant="default">Подключён</Badge>
                ) : (
                  <Badge variant="secondary">Локальный режим</Badge>
                )}
              </CardAction>
            </CardHeader>

            <CardContent className="space-y-4">
              {isGoogleConnected ? (
                <div className="space-y-1.5 rounded-lg border bg-muted/30 p-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-muted-foreground">Аккаунт Google</span>
                    <span className="font-medium">{status.accountEmail ?? 'Не указан'}</span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-muted-foreground">Корневая папка</span>
                    <span className="font-medium">{status.rootFolderName ?? 'Хлопушка'}</span>
                  </div>
                  {status.connectedAt && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-muted-foreground">Подключено</span>
                      <span>{formatConnectedAt(status.connectedAt)}</span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-1 rounded-lg border bg-muted/30 p-3 text-sm">
                  <p className="font-medium">Локальный режим</p>
                  <p className="text-muted-foreground">
                    Google Диск не подключён — загружаемые файлы сохраняются локально во временное
                    хранилище для разработки ({StorageProvider.LOCAL_DEV}).
                  </p>
                </div>
              )}

              <div className="space-y-1.5 rounded-lg border p-3 text-sm">
                <div className="flex items-center gap-1.5 font-medium">
                  <FolderTree className="size-4 text-muted-foreground" />
                  <span>Структура папок на Диске</span>
                </div>
                <p className="text-muted-foreground">
                  Хлопушка автоматически раскладывает загруженные файлы по проектам и разделам:
                </p>
                <code className="block overflow-x-auto rounded-md bg-muted px-2.5 py-1.5 font-mono text-xs">
                  Хлопушка / &lt;Студия&gt; / &lt;Проект&gt; / &lt;Материалы|Задачи&gt;/
                </code>
              </div>

              {canManage && !status.connected && !status.oauthConfigured && (
                <Alert>
                  <AlertCircle className="size-4" />
                  <AlertTitle>Google OAuth2 не настроен на сервере</AlertTitle>
                  <AlertDescription>
                    Чтобы подключить Google Диск, задайте переменные{' '}
                    <code className="font-mono text-xs">GOOGLE_CLIENT_ID</code> и{' '}
                    <code className="font-mono text-xs">GOOGLE_CLIENT_SECRET</code> в{' '}
                    <code className="font-mono text-xs">.env</code> и перезапустите сервер.
                  </AlertDescription>
                </Alert>
              )}
            </CardContent>

            {canManage && (
              <CardFooter className="flex flex-wrap items-center justify-between gap-3">
                {status.connected ? (
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={disconnectStorage.isPending}
                    onClick={() => disconnectStorage.mutate()}
                  >
                    <Unplug className="size-4" />
                    {disconnectStorage.isPending ? 'Отключаем…' : 'Отключить Google Диск'}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    disabled={!status.oauthConfigured || connectGoogleDrive.isPending}
                    onClick={() => connectGoogleDrive.mutate()}
                  >
                    <Cloud className="size-4" />
                    {connectGoogleDrive.isPending ? 'Переходим в Google…' : 'Подключить Google Диск'}
                  </Button>
                )}
              </CardFooter>
            )}
          </Card>
        ) : null}

        <TelegramUserCard />
        <TelegramStudioCard studioId={studio.id} canManage={canManage} />
      </div>
    </div>
  );
}
