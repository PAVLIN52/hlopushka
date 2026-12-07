'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { AddStudioMemberDto, StudioMemberDto, StudioRole } from '@hlopushka/shared';

import { studiosApi } from './api';
import { studioKey, STUDIOS_KEY } from './use-studios';

/** Ключ кеша сотрудников студии. */
export const studioMembersKey = (studioId: string) => ['studios', studioId, 'members'] as const;

/** Список сотрудников студии в порядке добавления. */
export function useStudioMembers(studioId: string | undefined) {
  return useQuery<StudioMemberDto[]>({
    queryKey: studioMembersKey(studioId ?? ''),
    queryFn: () => studiosApi.listMembers(studioId!),
    enabled: Boolean(studioId),
  });
}

/** Добавление зарегистрированного пользователя в студию по email (FR-008). */
export function useAddStudioMember(studioId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (dto: AddStudioMemberDto) => studiosApi.addMember(studioId, dto),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: studioMembersKey(studioId) });
      void queryClient.invalidateQueries({ queryKey: STUDIOS_KEY });
    },
  });
}

/** Смена роли сотрудника в студии (назначить или снять руководителя). */
export function useUpdateStudioMemberRole(studioId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: StudioRole }) =>
      studiosApi.updateMemberRole(studioId, userId, { role }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: studioMembersKey(studioId) });
      void queryClient.invalidateQueries({ queryKey: studioKey(studioId) });
      void queryClient.invalidateQueries({ queryKey: STUDIOS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
    },
  });
}

/** Удаление сотрудника из студии (отключает от всех проектов студии, FR-008). */
export function useRemoveStudioMember(studioId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => studiosApi.removeMember(studioId, userId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: studioMembersKey(studioId) });
      void queryClient.invalidateQueries({ queryKey: studioKey(studioId) });
      void queryClient.invalidateQueries({ queryKey: STUDIOS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
    },
  });
}
