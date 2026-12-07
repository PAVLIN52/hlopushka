'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type {
  CreateProjectDto,
  ProjectDetailsDto,
  ProjectSummaryDto,
  UpdateProjectDto,
} from '@hlopushka/shared';

import { STUDIOS_KEY } from '@/features/studios/use-studios';

import { projectsApi } from './api';

/** Ключ кеша списка проектов студии. */
export const studioProjectsKey = (studioId: string) => ['studios', studioId, 'projects'] as const;

/** Ключ кеша конкретного проекта. */
export const projectKey = (projectId: string) => ['projects', projectId] as const;

/** Проекты студии: руководителю — все, сотруднику — только подключённые (FR-007). */
export function useProjects(studioId: string | undefined) {
  return useQuery<ProjectSummaryDto[]>({
    queryKey: studioProjectsKey(studioId ?? ''),
    queryFn: () => projectsApi.list(studioId!),
    enabled: Boolean(studioId),
  });
}

/** Данные проекта со студией и ролью текущего пользователя. */
export function useProject(projectId: string | undefined) {
  return useQuery<ProjectDetailsDto>({
    queryKey: projectKey(projectId ?? ''),
    queryFn: () => projectsApi.get(projectId!),
    enabled: Boolean(projectId),
  });
}

/** Создание проекта в студии (только руководитель, FR-009). */
export function useCreateProject(studioId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (dto: CreateProjectDto) => projectsApi.create(studioId, dto),
    onSuccess: (project) => {
      queryClient.setQueryData(projectKey(project.id), project);
      void queryClient.invalidateQueries({ queryKey: studioProjectsKey(studioId) });
      void queryClient.invalidateQueries({ queryKey: STUDIOS_KEY });
    },
  });
}

/** Обновление названия, описания или даты сдачи проекта (только руководитель). */
export function useUpdateProject(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (dto: UpdateProjectDto) => projectsApi.update(projectId, dto),
    onSuccess: (project) => {
      queryClient.setQueryData(projectKey(projectId), project);
      void queryClient.invalidateQueries({ queryKey: studioProjectsKey(project.studioId) });
    },
  });
}
