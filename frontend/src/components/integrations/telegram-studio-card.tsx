'use client';

import {
  AlertCircle,
  Bot,
  Check,
  Clock,
  Copy,
  MessageSquareText,
  RefreshCw,
  Sparkles,
  Terminal,
  Unplug,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import type { TelegramLinkCodeDto } from '@hlopushka/shared';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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
  useCreateStudioTelegramLinkCode,
  useStudioTelegramStatus,
  useUnlinkStudioTelegramChat,
} from '@/features/telegram/use-telegram';
import { ApiRequestError } from '@/lib/api-client';

interface TelegramStudioCardProps {
  studioId: string;
  canManage: boolean;
}

function formatBotUsername(username: string): string {
  return username.startsWith('@') ? username : `@${username}`;
}

function formatLinkedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

/** Карточки Telegram-бота студии (групповые чаты и команды) и ИИ-анализа Gemini. */
export function TelegramStudioCard({ studioId, canManage }: TelegramStudioCardProps) {
  const studioTelegramQuery = useStudioTelegramStatus(studioId);
  const createStudioLinkCode = useCreateStudioTelegramLinkCode(studioId);
  const unlinkStudioChat = useUnlinkStudioTelegramChat(studioId);

  const [linkCode, setLinkCode] = useState<TelegramLinkCodeDto | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [copied, setCopied] = useState(false);
  const [pendingUnlinkChatId, setPendingUnlinkChatId] = useState<string | null>(null);

  useEffect(() => {
    if (!linkCode) return;
    const intervalId = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(intervalId);
  }, [linkCode]);

  useEffect(() => {
    if (!copied) return;
    const timeoutId = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timeoutId);
  }, [copied]);

  const handleGenerateGroupCode = () => {
    createStudioLinkCode.mutate(undefined, {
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

  const handleUnlinkChat = (chatId: string) => {
    setPendingUnlinkChatId(chatId);
    unlinkStudioChat.mutate(chatId, {
      onSettled: () => {
        setPendingUnlinkChatId(null);
      },
    });
  };

  if (studioTelegramQuery.isPending) {
    return (
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="h-64 animate-pulse rounded-xl bg-muted" />
        <div className="h-64 animate-pulse rounded-xl bg-muted" />
      </div>
    );
  }

  if (studioTelegramQuery.error) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="size-4" />
        <AlertTitle>Не удалось загрузить статус Telegram-бота и ИИ</AlertTitle>
        <AlertDescription>
          {studioTelegramQuery.error instanceof ApiRequestError
            ? studioTelegramQuery.error.message
            : 'Проверьте соединение с сервером и попробуйте ещё раз.'}
        </AlertDescription>
      </Alert>
    );
  }

  const status = studioTelegramQuery.data;
  const formattedBotUsername = status.botUsername ? formatBotUsername(status.botUsername) : null;
  const remainingTime = linkCode ? formatCodeRemainingTime(linkCode.expiresAt, nowMs) : null;
  const isGeminiActive = status.aiProvider === 'gemini';

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[1.35fr_1fr]">
      <Card data-testid="telegram-studio-card">
        <CardHeader>
          <div className="flex items-center gap-2">
            <Bot
              className={status.botConfigured ? 'size-5 text-primary' : 'size-5 text-muted-foreground'}
            />
            <CardTitle>Telegram-бот студии</CardTitle>
          </div>
          <CardDescription>
            Приём правок, сообщений и файлов из рабочих групповых чатов напрямую в «Пачку»
            материалов.
          </CardDescription>
          <CardAction>
            {status.botConfigured ? (
              <Badge
                variant="outline"
                className="border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
              >
                {formattedBotUsername ? `Бот активен (${formattedBotUsername})` : 'Бот активен'}
              </Badge>
            ) : (
              <Badge variant="secondary">Локальный режим</Badge>
            )}
          </CardAction>
        </CardHeader>

        <CardContent className="space-y-4">
          {!status.botConfigured && (
            <Alert>
              <AlertCircle className="size-4" />
              <AlertTitle>Telegram-бот работает в локальном режиме</AlertTitle>
              <AlertDescription>
                Переменная <code className="font-mono text-xs">TELEGRAM_BOT_TOKEN</code> не задана в{' '}
                <code className="font-mono text-xs">.env</code> на сервере. Добавьте токен бота от
                @BotFather и перезапустите сервер, чтобы принимать сообщения из Telegram.
              </AlertDescription>
            </Alert>
          )}

          <div className="space-y-2 rounded-lg border p-3 text-sm">
            <div className="flex items-center gap-1.5 font-medium">
              <Terminal className="size-4 text-muted-foreground" />
              <span>Шпаргалка по командам</span>
            </div>
            <ul className="space-y-1.5 text-muted-foreground">
              <li className="flex flex-wrap items-baseline gap-1.5">
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  /add
                </code>
                <span>— реплай на сообщение или файл в групповом чате</span>
              </li>
              <li className="flex flex-wrap items-baseline gap-1.5">
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  /add 5
                </code>
                <span>— последние 5 сообщений из чата в один материал</span>
              </li>
              <li>
                Пересылка боту в личку — быстрое добавление материала без привязки к группе
              </li>
            </ul>
          </div>

          <div className="space-y-2" data-testid="telegram-studio-chats">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-sm font-medium">
                <MessageSquareText className="size-4 text-muted-foreground" />
                <span>Привязанные групповые чаты</span>
              </div>
              {status.chats.length > 0 && (
                <Badge variant="secondary">{status.chats.length}</Badge>
              )}
            </div>

            {status.chats.length === 0 ? (
              <div className="rounded-lg border border-dashed bg-muted/20 px-3 py-4 text-center text-sm text-muted-foreground">
                Привязанных групповых чатов пока нет
              </div>
            ) : (
              <ul className="divide-y rounded-lg border">
                {status.chats.map((chat) => {
                  const isUnlinking =
                    unlinkStudioChat.isPending && pendingUnlinkChatId === chat.id;
                  return (
                    <li
                      key={chat.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-sm"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <p className="truncate font-medium">{chat.title}</p>
                        <p className="text-xs text-muted-foreground">
                          Привязал {chat.linkedBy.name} · {formatLinkedAt(chat.createdAt)}
                        </p>
                      </div>

                      {canManage && (
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          data-testid={`telegram-unlink-chat-${chat.id}`}
                          disabled={isUnlinking}
                          onClick={() => handleUnlinkChat(chat.id)}
                        >
                          <Unplug className="size-3.5" />
                          {isUnlinking ? 'Отвязываем…' : 'Отвязать'}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {canManage && linkCode && (
            <div className="space-y-3 rounded-lg border border-primary/25 bg-primary/5 p-3.5 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">Команда для привязки группового чата</span>
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <Clock className="size-3.5" />
                  {remainingTime ? `Действует ещё ${remainingTime}` : 'Срок действия кода истёк'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <code
                  data-testid="telegram-studio-link-command"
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

              <p className="text-xs text-muted-foreground">
                Добавьте бота в рабочий чат и отправьте эту команду
              </p>
            </div>
          )}
        </CardContent>

        {canManage && (
          <CardFooter className="flex flex-wrap items-center justify-between gap-3">
            <Button
              type="button"
              data-testid="telegram-studio-link-button"
              disabled={createStudioLinkCode.isPending}
              onClick={handleGenerateGroupCode}
            >
              <Bot className="size-4" />
              {createStudioLinkCode.isPending ? 'Создаём код…' : 'Сгенерировать код для группы'}
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={studioTelegramQuery.isFetching}
              onClick={() => studioTelegramQuery.refetch()}
            >
              <RefreshCw
                className={studioTelegramQuery.isFetching ? 'size-3.5 animate-spin' : 'size-3.5'}
              />
              Обновить чаты
            </Button>
          </CardFooter>
        )}
      </Card>

      <Card data-testid="gemini-ai-card">
        <CardHeader>
          <div className="flex items-center gap-2">
            <Sparkles
              className={isGeminiActive ? 'size-5 text-emerald-600 dark:text-emerald-400' : 'size-5 text-muted-foreground'}
            />
            <CardTitle>ИИ-анализ (Gemini)</CardTitle>
          </div>
          <CardDescription>
            Интеллектуальный разбор сообщений и контекста из Telegram в структурированные материалы.
          </CardDescription>
          <CardAction>
            {isGeminiActive ? (
              <Badge
                variant="outline"
                className="border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
              >
                Gemini API
              </Badge>
            ) : (
              <Badge variant="secondary">Локальный анализатор</Badge>
            )}
          </CardAction>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="space-y-1.5 rounded-lg border bg-muted/30 p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted-foreground">Режим анализа</span>
              <span className="font-medium">
                {isGeminiActive ? 'Google Gemini API' : 'Локальный анализатор'}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted-foreground">Активная модель</span>
              <code className="rounded bg-background px-1.5 py-0.5 font-mono text-xs font-medium">
                {status.aiModel}
              </code>
            </div>
          </div>

          <div className="space-y-2 rounded-lg border p-3 text-sm">
            <p className="font-medium">Что определяет ИИ при команде /add</p>
            <p className="text-muted-foreground">
              Анализирует переписку и вложения из команды{' '}
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">
                /add
              </code>
              , чтобы автоматически предложить заголовок, краткое описание (summary), подходящий
              проект студии, тип задачи и дедлайн.
            </p>
            <p className="text-xs text-muted-foreground">
              Поддерживается подключение через прокси{' '}
              <code className="font-mono text-xs">GEMINI_BASE_URL</code> в серверном{' '}
              <code className="font-mono text-xs">.env</code>
              {!isGeminiActive && (
                <>
                  {' '}
                  (для активации облачного режима также задайте{' '}
                  <code className="font-mono text-xs">GEMINI_API_KEY</code>)
                </>
              )}
              .
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
