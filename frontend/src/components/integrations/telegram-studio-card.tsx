'use client';

import { AlertCircle, Sparkles } from 'lucide-react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';

import { useStudioTelegramStatus } from '@/features/telegram/use-telegram';
import { ApiRequestError } from '@/lib/api-client';

interface TelegramStudioCardProps {
  studioId: string;
  canManage?: boolean;
}

/** Карточка статуса ИИ-анализа (Gemini) на странице интеграций студии. */
export function TelegramStudioCard({ studioId }: TelegramStudioCardProps) {
  const studioTelegramQuery = useStudioTelegramStatus(studioId);

  if (studioTelegramQuery.isPending) {
    return <div className="h-52 animate-pulse rounded-xl bg-muted" />;
  }

  if (studioTelegramQuery.error) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="size-4" />
        <AlertTitle>Не удалось загрузить статус ИИ-анализа</AlertTitle>
        <AlertDescription>
          {studioTelegramQuery.error instanceof ApiRequestError
            ? studioTelegramQuery.error.message
            : 'Проверьте соединение с сервером и попробуйте ещё раз.'}
        </AlertDescription>
      </Alert>
    );
  }

  const status = studioTelegramQuery.data;
  const isGeminiActive = status.aiProvider === 'gemini';

  return (
    <Card data-testid="gemini-ai-card">
      <CardHeader>
        <div className="flex items-center gap-2">
          <Sparkles
            className={
              isGeminiActive
                ? 'size-5 text-emerald-600 dark:text-emerald-400'
                : 'size-5 text-muted-foreground'
            }
          />
          <CardTitle>ИИ-анализ (Gemini)</CardTitle>
        </div>
        <CardDescription>
          Интеллектуальный разбор пересланных сообщений и файлов из Telegram в материалы проекта.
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
          <p className="font-medium">Что определяет ИИ при пересылке боту</p>
          <p className="text-muted-foreground">
            Анализирует текст и вложения, чтобы автоматически предложить название, краткую суть,
            подходящий проект студии, тип задачи и дедлайн.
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
  );
}
