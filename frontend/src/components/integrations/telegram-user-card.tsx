'use client';

import {
  AlertCircle,
  Bell,
  BellOff,
  Check,
  Clock,
  Copy,
  ExternalLink,
  RefreshCw,
  Send,
  Unplug,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import type { TelegramLinkCodeDto } from '@hlopushka/shared';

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

import { formatCodeRemainingTime } from '@/features/telegram/format-expiry';
import {
  useCreateUserTelegramLinkCode,
  useMyTelegramStatus,
  useUnlinkMyTelegram,
  useUpdateTelegramNotifications,
} from '@/features/telegram/use-telegram';
import { ApiRequestError } from '@/lib/api-client';

function formatTelegramUsername(username: string): string {
  return username.startsWith('@') ? username : `@${username}`;
}

/** Карточка привязки личного Telegram-аккаунта текущего пользователя и настройки уведомлений. */
export function TelegramUserCard() {
  const myTelegramQuery = useMyTelegramStatus();
  const createUserLinkCode = useCreateUserTelegramLinkCode();
  const updateNotifications = useUpdateTelegramNotifications();
  const unlinkMyTelegram = useUnlinkMyTelegram();

  const [linkCode, setLinkCode] = useState<TelegramLinkCodeDto | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [copied, setCopied] = useState(false);

  const isLinked = Boolean(myTelegramQuery.data?.linked);

  useEffect(() => {
    if (!linkCode || isLinked) return;
    const intervalId = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(intervalId);
  }, [linkCode, isLinked]);

  useEffect(() => {
    if (!copied) return;
    const timeoutId = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timeoutId);
  }, [copied]);

  const handleGenerateCode = () => {
    createUserLinkCode.mutate(undefined, {
      onSuccess: (data) => {
        setLinkCode(data);
        setNowMs(Date.now());
        setCopied(false);
      },
    });
  };

  const handleCopyCommand = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      toast.success('Команда скопирована в буфер обмена');
    } catch {
      toast.error('Не удалось скопировать команду');
    }
  };

  const handleToggleNotifications = (nextEnabled: boolean) => {
    updateNotifications.mutate(nextEnabled);
  };

  const handleUnlink = () => {
    unlinkMyTelegram.mutate(undefined, {
      onSuccess: () => {
        setLinkCode(null);
      },
    });
  };

  if (myTelegramQuery.isPending) {
    return (
      <Card data-testid="telegram-user-card">
        <CardHeader>
          <div className="h-5 w-44 animate-pulse rounded bg-muted" />
          <div className="h-4 w-72 animate-pulse rounded bg-muted" />
        </CardHeader>
        <CardContent>
          <div className="h-20 animate-pulse rounded-lg bg-muted" />
        </CardContent>
      </Card>
    );
  }

  if (myTelegramQuery.error) {
    return (
      <Card data-testid="telegram-user-card">
        <CardHeader>
          <div className="flex items-center gap-2">
            <Send className="size-5 text-muted-foreground" />
            <CardTitle>Личный Telegram</CardTitle>
          </div>
        </CardHeader>
        <CardContent>
          <Alert variant="destructive">
            <AlertCircle className="size-4" />
            <AlertTitle>Не удалось загрузить статус Telegram</AlertTitle>
            <AlertDescription>
              {myTelegramQuery.error instanceof ApiRequestError
                ? myTelegramQuery.error.message
                : 'Проверьте соединение с сервером и попробуйте ещё раз.'}
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>
    );
  }

  const status = myTelegramQuery.data;
  const formattedUsername = status.telegramUsername
    ? formatTelegramUsername(status.telegramUsername)
    : null;
  const remainingTime = linkCode ? formatCodeRemainingTime(linkCode.expiresAt, nowMs) : null;

  return (
    <Card data-testid="telegram-user-card">
      <CardHeader>
        <div className="flex items-center gap-2">
          <Send className={status.linked ? 'size-5 text-primary' : 'size-5 text-muted-foreground'} />
          <CardTitle>Личный Telegram</CardTitle>
        </div>
        <CardDescription>
          Получайте личные уведомления по задачам и пересылайте сообщения или файлы боту напрямую.
        </CardDescription>
        <CardAction>
          {status.linked ? (
            <Badge
              variant="outline"
              className="border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
            >
              {formattedUsername ? `Привязан (${formattedUsername})` : 'Привязан'}
            </Badge>
          ) : (
            <Badge variant="secondary">Не привязан</Badge>
          )}
        </CardAction>
      </CardHeader>

      <CardContent className="space-y-4">
        {status.linked ? (
          <>
            <div className="space-y-1.5 rounded-lg border bg-muted/30 p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground">Аккаунт Telegram</span>
                <span className="font-medium">
                  {formattedUsername ?? 'Личный аккаунт привязан'}
                </span>
              </div>
              {status.botUsername && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-muted-foreground">Бот Хлопушки</span>
                  <span className="font-mono text-xs font-medium">
                    {formatTelegramUsername(status.botUsername)}
                  </span>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
              <div className="flex items-start gap-2.5">
                {status.notificationsEnabled ? (
                  <Bell className="mt-0.5 size-4 shrink-0 text-primary" />
                ) : (
                  <BellOff className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                )}
                <div className="space-y-0.5">
                  <p id="telegram-notifications-label" className="text-sm font-medium">
                    Получать уведомления в Telegram
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Назначение задач, обновления статусов и напоминания о сроках.
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={status.notificationsEnabled}
                aria-labelledby="telegram-notifications-label"
                data-testid="telegram-notifications-toggle"
                disabled={updateNotifications.isPending}
                onClick={() => handleToggleNotifications(!status.notificationsEnabled)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 ${
                  status.notificationsEnabled ? 'bg-primary' : 'bg-muted-foreground/30'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`pointer-events-none block size-5 rounded-full bg-background shadow-sm transition-transform ${
                    status.notificationsEnabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="space-y-1 rounded-lg border bg-muted/30 p-3 text-sm">
              <p className="font-medium">Личный аккаунт не привязан</p>
              <p className="text-muted-foreground">
                Сгенерируйте одноразовый код и отправьте команду боту в личном чате Telegram, чтобы
                связать аккаунт с вашим профилем в Хлопушке.
              </p>
            </div>

            {linkCode && (
              <div className="space-y-3 rounded-lg border border-primary/25 bg-primary/5 p-3.5 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">Одноразовая команда для бота</span>
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    <Clock className="size-3.5" />
                    {remainingTime ? `Действует ещё ${remainingTime}` : 'Срок действия кода истёк'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <code
                    data-testid="telegram-user-link-command"
                    className="flex-1 overflow-x-auto rounded-md border bg-background px-3 py-2 font-mono text-xs select-all"
                  >
                    {linkCode.command}
                  </code>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleCopyCommand(linkCode.command)}
                  >
                    {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                    {copied ? 'Скопировано' : 'Копировать'}
                  </Button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-muted-foreground">
                    Отправьте эту команду боту в личные сообщения, затем нажмите «Обновить статус».
                  </p>
                  {linkCode.deepLinkUrl && (
                    <a
                      href={linkCode.deepLinkUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={buttonVariants({ size: 'sm' })}
                    >
                      <ExternalLink className="size-3.5" />
                      Открыть бота в Telegram
                    </a>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>

      <CardFooter className="flex flex-wrap items-center justify-between gap-3">
        {status.linked ? (
          <Button
            type="button"
            variant="destructive"
            data-testid="telegram-user-unlink-button"
            disabled={unlinkMyTelegram.isPending}
            onClick={handleUnlink}
          >
            <Unplug className="size-4" />
            {unlinkMyTelegram.isPending ? 'Отвязываем…' : 'Отвязать Telegram'}
          </Button>
        ) : (
          <>
            <Button
              type="button"
              data-testid="telegram-user-link-button"
              disabled={createUserLinkCode.isPending}
              onClick={handleGenerateCode}
            >
              <Send className="size-4" />
              {createUserLinkCode.isPending ? 'Создаём код…' : 'Привязать мой Telegram'}
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={myTelegramQuery.isFetching}
              onClick={() => myTelegramQuery.refetch()}
            >
              <RefreshCw
                className={myTelegramQuery.isFetching ? 'size-3.5 animate-spin' : 'size-3.5'}
              />
              Обновить статус
            </Button>
          </>
        )}
      </CardFooter>
    </Card>
  );
}
