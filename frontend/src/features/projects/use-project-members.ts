'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { AddProjectMemberDto, ProjectMemberDto } from '@hlopushka/shared';

import { boardKey } from '@/features/board/use-board';
import { STUDIOS_KEY } from '@/features/studios/use-studios';

import { projectsApi } from './api';

/** Ключ кеша участников проекта. */
export const projectMembersKey = (projectId: string) => ['projects', projectId, 'members'] as const;

/** Список участников, подключённых к проекту. */
export function useProjectMembers(projectId: string | undefined) {
  return useQuery<ProjectMemberDto[]>({
    queryKey: projectMembersKey(projectId ?? ''),
    queryFn: () => projectsApi.listMembers(projectId!),
    enabled: Boolean(projectId),
  });
}

/** Подключение сотрудника студии к проекту (только руководитель, FR-009). */
export function useAddProjectMember(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (dto: AddProjectMemberDto) => projectsApi.addMember(projectId, dto),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectMembersKey(projectId) });
      void queryClient.invalidateQueries({ queryKey: STUDIOS_KEY });
    },
  });
}

/** Отключение сотрудника от проекта (снимает его с задач проекта). */
export function useRemoveProjectMember(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => projectsApi.removeMember(projectId, userId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectMembersKey(projectId) });
      void queryClient.invalidateQueries({ queryKey: boardKey(projectId) });
      void queryClient.invalidateQueries({ queryKey: STUDIOS_KEY });
    },
  });
}
