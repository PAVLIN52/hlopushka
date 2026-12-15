'use client';

import {
  AlertTriangle,
  CalendarPlus,
  Check,
  Copy,
  Download,
  ExternalLink,
  RefreshCw,
} from 'lucide-react';
import { useState } from 'react';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import {
  useCalendarSubscription,
  useRotateCalendarSubscription,
} from '@/features/calendar/use-calendar-subscription';
import { ApiRequestError } from '@/lib/api-client';

export interface CalendarSubscribeDialogProps {
  triggerClassName?: string;
}

/** Модальное окно подключения личного `.ics` / `webcal://`-календаря (Apple Calendar и Google Calendar). */
export function CalendarSubscribeDialog({ triggerClassName }: CalendarSubscribeDialogProps) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmingRotate, setConfirmingRotate] = useState(false);

  const subscriptionQuery = useCalendarSubscription(open);
  const rotateSubscription = useRotateCalendarSubscription();

  const data = subscriptionQuery.data;
  const isLocalHttpFeed = Boolean(
    data?.feedUrl && /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(data.feedUrl),
  );
  const downloadUrl = data?.feedUrl ? `${data.feedUrl}?download=1` : '';

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setCopied(false);
      setConfirmingRotate(false);
      rotateSubscription.reset();
    }
  };

  const handleCopyFeedUrl = async () => {
    if (!data?.feedUrl) return;
    try {
      await navigator.clipboard.writeText(data.feedUrl);
      setCopied(true);
      toast.success('Ссылка скопирована');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Не удалось скопировать ссылку. Скопируйте её вручную из поля ниже.');
    }
  };

  const handleConfirmRotate = () => {
    rotateSubscription.mutate(undefined, {
      onSuccess: () => {
        setConfirmingRotate(false);
        setCopied(false);
      },
    });
  };

  const subscriptionErrorMessage =
    subscriptionQuery.error instanceof ApiRequestError
      ? subscriptionQuery.error.message
      : subscriptionQuery.error
        ? 'Не удалось получить ссылку на календарь. Попробуйте ещё раз.'
        : null;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger
        render={
          <Button
            type="button"
            variant="outline"
            className={triggerClassName}
            data-testid="calendar-subscribe-trigger"
          >
            <CalendarPlus className="size-4" />
            Подключить календарь
          </Button>
        }
      />

      <DialogContent
        className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
        data-testid="calendar-subscribe-dialog"
      >
        <DialogHeader>
          <DialogTitle>Подключить календарь</DialogTitle>
          <DialogDescription>
            В ваш личный календарь попадают съёмки и смены, к которым вы привязаны, дедлайны
            назначенных на вас задач и даты сдачи ваших проектов.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          {subscriptionQuery.isLoading ? (
            <div className="rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">
              Загружаем персональную ссылку календаря…
            </div>
          ) : subscriptionErrorMessage ? (
            <Alert variant="destructive">
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>{subscriptionErrorMessage}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void subscriptionQuery.refetch();
                  }}
                >
                  Повторить
                </Button>
              </AlertDescription>
            </Alert>
          ) : data ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={data.webcalUrl}
                  className={buttonVariants({ variant: 'default' })}
                  data-testid="calendar-apple-link"
                >
                  <ExternalLink className="size-4" />
                  Apple Calendar
                </a>
                <a
                  href={data.googleCalendarUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonVariants({ variant: 'secondary' })}
                  data-testid="calendar-google-link"
                >
                  <ExternalLink className="size-4" />
                  Google Calendar
                </a>
                <a
                  href={downloadUrl}
                  download="hlopushka.ics"
                  className={buttonVariants({ variant: 'outline' })}
                  data-testid="calendar-download-ics"
                >
                  <Download className="size-4" />
                  Скачать .ics
                </a>
              </div>

              {isLocalHttpFeed && (
                <Alert>
                  <AlertTriangle className="size-4" />
                  <AlertDescription className="text-xs leading-relaxed">
                    Сервер запущен локально по <code className="font-mono">http://localhost</code>.
                    iCloud и Google Calendar умеют подписываться по ссылке в 1 клик только на
                    боевой HTTPS-домен. Локально нажмите <strong>«Скачать .ics»</strong> (импорт в
                    1 клик) или в Apple Calendar выберите <strong>Файл → Новая подписка (⌥⌘S)</strong>,
                    вставьте ссылку ниже и укажите размещение <strong>«На моём Mac»</strong>.
                  </AlertDescription>
                </Alert>
              )}

              <div className="grid gap-1.5">
                <Label htmlFor="calendar-feed-url">Ссылка на .ics-фид</Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="calendar-feed-url"
                    type="text"
                    readOnly
                    value={data.feedUrl}
                    onFocus={(event) => event.currentTarget.select()}
                    className="font-mono text-xs"
                    data-testid="calendar-feed-url"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      void handleCopyFeedUrl();
                    }}
                    data-testid="calendar-copy-url"
                  >
                    {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                    {copied ? 'Скопировано' : 'Копировать'}
                  </Button>
                </div>
              </div>

              <div className="grid gap-2 rounded-lg border bg-muted/30 p-3 text-sm">
                <p className="font-medium text-foreground">Как подключить:</p>
                <ol className="list-decimal space-y-1.5 pl-4 text-muted-foreground">
                  <li>
                    <span className="font-medium text-foreground">Apple Calendar (Mac / iPhone):</span>{' '}
                    нажмите «Apple Calendar» и подтвердите подписку. Если браузер не открыл
                    приложение, откройте Календарь → Файл → Новая подписка на календарь (⌥⌘S) и
                    вставьте ссылку.
                  </li>
                  <li>
                    <span className="font-medium text-foreground">Google Calendar:</span> нажмите
                    «Google Calendar» для подписки в 1 клик (или Настройки → Добавить календарь → По
                    URL).
                  </li>
                </ol>
              </div>

              <div className="grid gap-2.5 rounded-lg border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="grid gap-0.5">
                    <span className="text-sm font-medium">Безопасность ссылки</span>
                    <span className="text-xs text-muted-foreground">
                      Если ссылка попала к посторонним, вы можете перевыпустить её.
                    </span>
                  </div>
                  {!confirmingRotate && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setConfirmingRotate(true)}
                      disabled={rotateSubscription.isPending}
                      data-testid="calendar-rotate-url"
                    >
                      <RefreshCw className="size-3.5" />
                      Перевыпустить ссылку
                    </Button>
                  )}
                </div>

                {confirmingRotate && (
                  <div className="grid gap-2.5 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
                    <div className="flex items-start gap-2 text-sm text-destructive">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                      <span>Старая ссылка перестанет работать в подключённых календарях.</span>
                    </div>
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setConfirmingRotate(false)}
                        disabled={rotateSubscription.isPending}
                      >
                        Отмена
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        onClick={handleConfirmRotate}
                        disabled={rotateSubscription.isPending}
                        data-testid="calendar-confirm-rotate"
                      >
                        {rotateSubscription.isPending
                          ? 'Перевыпускаем…'
                          : 'Подтвердить перевыпуск'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>

        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" />}>Закрыть</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
