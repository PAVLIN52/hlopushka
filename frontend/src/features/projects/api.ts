import type {
  AddProjectMemberDto,
  CreateProjectDto,
  ProjectDetailsDto,
  ProjectMemberDto,
  ProjectSummaryDto,
  UpdateProjectDto,
} from '@hlopushka/shared';

import { api } from '@/lib/api-client';

/** Запросы проектов и их участников (contracts/rest-api.md → Projects, Project members). */
export const projectsApi = {
  list: (studioId: string) => api.get<ProjectSummaryDto[]>(`/studios/${studioId}/projects`),
  get: (projectId: string) => api.get<ProjectDetailsDto>(`/projects/${projectId}`),
  create: (studioId: string, dto: CreateProjectDto) =>
    api.post<ProjectDetailsDto>(`/studios/${studioId}/projects`, dto),
  update: (projectId: string, dto: UpdateProjectDto) =>
    api.patch<ProjectDetailsDto>(`/projects/${projectId}`, dto),
  listMembers: (projectId: string) => api.get<ProjectMemberDto[]>(`/projects/${projectId}/members`),
  addMember: (projectId: string, dto: AddProjectMemberDto) =>
    api.post<ProjectMemberDto>(`/projects/${projectId}/members`, dto),
  removeMember: (projectId: string, userId: string) =>
    api.delete<void>(`/projects/${projectId}/members/${userId}`),
};
