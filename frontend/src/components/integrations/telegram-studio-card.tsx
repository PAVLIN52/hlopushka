'use client';

import {
  AlertCircle,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  ShieldCheck,
  Sparkles,
  Unplug,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';

import type { AllowedGeminiModel } from '@hlopushka/shared';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import {
  useDeleteStudioAiKey,
  useSaveStudioAiKey,
  useStudioAiStatus,
} from '@/features/ai/use-studio-ai';
import { ApiRequestError } from '@/lib/api-client';

interface TelegramStudioCardProps {
  studioId: string;
  canManage?: boolean;
}

const MODEL_LABELS: Readonly<Record<AllowedGeminiModel, string>> = {
  'gemini-3.5-flash-lite': 'gemini-3.5-flash-lite — Быстрая (рекомендуется)',
  'gemini-3-flash-preview': 'gemini-3-flash-preview — Новая Flash',
  'gemini-3.1-flash-lite': 'gemini-3.1-flash-lite — Лёгкая',
  'gemini-3.1-pro-preview': 'gemini-3.1-pro-preview — Максимальное качество',
};

function formatConnectedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

/** Карточка подключения собственного Gemini API-ключа студии (BYOK) и статуса ИИ-анализа. */
export function TelegramStudioCard({ studioId, canManage = false }: TelegramStudioCardProps) {
  const studioAiQuery = useStudioAiStatus(studioId);
  const saveKey = useSaveStudioAiKey(studioId);
  const deleteKey = useDeleteStudioAiKey(studioId);

  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [selectedModel, setSelectedModel] = useState<AllowedGeminiModel>('gemini-3.5-flash-lite');
  const [formError, setFormError] = useState<string | null>(null);

  const status = studioAiQuery.data;

  useEffect(() => {
    if (!status) return;
    const isAllowed = status.availableModels.some((m) => m === status.model);
    if (isAllowed) {
      setSelectedModel(status.model as AllowedGeminiModel);
    } else if (status.availableModels[0]) {
      setSelectedModel(status.availableModels[0]);
    }
  }, [status]);

  if (studioAiQuery.isPending) {
    return <div className="h-64 animate-pulse rounded-xl bg-muted" />;
  }

  if (studioAiQuery.error || !status) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="size-4" />
        <AlertTitle>Не удалось загрузить статус ИИ-анализа</AlertTitle>
        <AlertDescription>
          {studioAiQuery.error instanceof ApiRequestError
            ? studioAiQuery.error.message
            : 'Проверьте соединение с сервером и попробуйте ещё раз.'}
        </AlertDescription>
      </Alert>
    );
  }

  const isStudioKey = status.mode === 'studio_key';
  const isServerFallback = status.mode === 'server_fallback';
  const isGeminiActive = isStudioKey || isServerFallback;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = apiKey.trim();
    if (trimmed.length < 10) {
      setFormError('Введите корректный API-ключ Google AI Studio (не короче 10 символов)');
      return;
    }

    setFormError(null);
    saveKey.mutate(
      { apiKey: trimmed, model: selectedModel },
      {
        onSuccess: () => {
          setApiKey('');
          setShowKey(false);
        },
        onError: (error) => {
          setFormError(
            error instanceof ApiRequestError
              ? error.message
              : 'Не удалось проверить API-ключ Gemini',
          );
        },
      },
    );
  };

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
          Интеллектуальный разбор пересланных сообщений, скриншотов и голосовых из Telegram в задачи
          проекта. Каждая студия использует свой собственный ключ Google AI Studio.
        </CardDescription>
        <CardAction>
          {isStudioKey ? (
            <Badge
              variant="outline"
              className="border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
            >
              Свой ключ {status.keyHint ?? ''}
            </Badge>
          ) : isServerFallback ? (
            <Badge
              variant="outline"
              className="border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
            >
              Gemini API (серверный)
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
              {isStudioKey
                ? 'Собственный ключ студии (BYOK)'
                : isServerFallback
                  ? 'Серверный ключ Gemini'
                  : 'Локальный анализатор (без нейросети)'}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted-foreground">Активная модель</span>
            <code className="rounded bg-background px-1.5 py-0.5 font-mono text-xs font-medium">
              {status.model}
            </code>
          </div>
          {isStudioKey && status.keyHint && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted-foreground">Подключённый ключ</span>
              <span className="font-mono text-xs font-medium">
                {status.keyHint}
                {status.connectedAt ? ` · ${formatConnectedAt(status.connectedAt)}` : ''}
              </span>
            </div>
          )}
        </div>

        {canManage ? (
          <form
            data-testid="gemini-byok-form"
            onSubmit={handleSubmit}
            className="space-y-3 rounded-lg border p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">
                {isStudioKey ? 'Заменить API-ключ или модель' : 'Подключить свой Gemini API-ключ'}
              </p>
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
              >
                Получить ключ в Google AI Studio
                <ExternalLink className="size-3" />
              </a>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="gemini-api-key">API-ключ Gemini</Label>
                <div className="relative">
                  <Input
                    id="gemini-api-key"
                    data-testid="gemini-api-key-input"
                    type={showKey ? 'text' : 'password'}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="AIza..."
                    value={apiKey}
                    onChange={(event) => {
                      setApiKey(event.target.value);
                      if (formError) setFormError(null);
                    }}
                    disabled={saveKey.isPending || deleteKey.isPending}
                    className="pr-9 font-mono text-xs"
                  />
                  <button
                    type="button"
                    aria-label={showKey ? 'Скрыть ключ' : 'Показать ключ'}
                    onClick={() => setShowKey((prev) => !prev)}
                    className="absolute inset-y-0 right-2 flex items-center text-muted-foreground hover:text-foreground"
                  >
                    {showKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="gemini-model">Модель</Label>
                <select
                  id="gemini-model"
                  data-testid="gemini-model-select"
                  value={selectedModel}
                  onChange={(event) => setSelectedModel(event.target.value as AllowedGeminiModel)}
                  disabled={saveKey.isPending || deleteKey.isPending}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {status.availableModels.map((model) => (
                    <option key={model} value={model}>
                      {MODEL_LABELS[model] ?? model}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {formError && (
              <p data-testid="gemini-byok-error" className="text-xs text-destructive">
                {formError}
              </p>
            )}

            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <ShieldCheck className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              Ключ проверяется перед сохранением, шифруется AES-256-GCM и используется только для
              вашей студии.
            </p>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <Button
                type="submit"
                data-testid="gemini-save-key-button"
                disabled={saveKey.isPending || deleteKey.isPending || apiKey.trim().length === 0}
              >
                {saveKey.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <KeyRound className="size-4" />
                )}
                {saveKey.isPending
                  ? 'Проверяем ключ…'
                  : isStudioKey
                    ? 'Обновить ключ'
                    : 'Проверить и сохранить'}
              </Button>

              {isStudioKey && (
                <Button
                  type="button"
                  variant="outline"
                  data-testid="gemini-disconnect-button"
                  disabled={saveKey.isPending || deleteKey.isPending}
                  onClick={() => deleteKey.mutate()}
                  className="text-destructive hover:text-destructive"
                >
                  {deleteKey.isPending ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Unplug className="size-4" />
                  )}
                  Отключить ключ
                </Button>
              )}
            </div>
          </form>
        ) : (
          <p className="text-xs text-muted-foreground">
            Подключить или заменить собственный API-ключ Gemini может руководитель студии.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
