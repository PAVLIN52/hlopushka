'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import type { CalendarSubscriptionDto } from '@hlopushka/shared';

import { ApiRequestError } from '@/lib/api-client';

import { getCalendarSubscription, rotateCalendarSubscription } from './api';

/** Ключ кеша персональных ссылок подписки пользователя на календарь. */
export const CALENDAR_SUBSCRIPTION_KEY = ['calendar-subscription'] as const;

/** Персональные ссылки `https://` и `webcal://` для подписки на `.ics`-фид. */
export function useCalendarSubscription(enabled = true) {
  return useQuery<CalendarSubscriptionDto>({
    queryKey: CALENDAR_SUBSCRIPTION_KEY,
    queryFn: getCalendarSubscription,
    enabled,
  });
}

/** Перевыпуск персональной ссылки подписки на календарь. */
export function useRotateCalendarSubscription() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: rotateCalendarSubscription,
    onSuccess: (subscription) => {
      queryClient.setQueryData<CalendarSubscriptionDto>(CALENDAR_SUBSCRIPTION_KEY, subscription);
      toast.success('Ссылка календаря перевыпущена');
    },
    onError: (error) => {
      toast.error(
        error instanceof ApiRequestError
          ? error.message
          : 'Не удалось перевыпустить ссылку календаря',
      );
    },
  });
}
