'use client';

import { WifiOff } from 'lucide-react';

/** Параметры баннера потери realtime-соединения с доской. */
export interface ConnectionBannerProps {
  visible: boolean;
}

/**
 * Предупреждение о переходе доски в резервный режим опроса
 * при обрыве WebSocket-соединения (FR-022, SC-007).
 */
export function ConnectionBanner({ visible }: ConnectionBannerProps) {
  if (!visible) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="connection-banner"
      className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-950 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-200"
    >
      <WifiOff className="size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
      <span>Нет связи — данные обновляются раз в минуту</span>
    </div>
  );
}
