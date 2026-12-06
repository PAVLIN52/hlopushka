import type {
  AddStudioMemberDto,
  CreateStudioDto,
  StudioDto,
  StudioMemberDto,
  StudioSummaryDto,
  UpdateStudioDto,
  UpdateStudioMemberRoleDto,
} from '@hlopushka/shared';

import { api } from '@/lib/api-client';

/** Запросы студий и их сотрудников (contracts/rest-api.md → Studios, Studio members). */
export const studiosApi = {
  list: () => api.get<StudioSummaryDto[]>('/studios'),
  get: (studioId: string) => api.get<StudioDto>(`/studios/${studioId}`),
  create: (dto: CreateStudioDto) => api.post<StudioDto>('/studios', dto),
  update: (studioId: string, dto: UpdateStudioDto) => api.patch<StudioDto>(`/studios/${studioId}`, dto),
  listMembers: (studioId: string) => api.get<StudioMemberDto[]>(`/studios/${studioId}/members`),
  addMember: (studioId: string, dto: AddStudioMemberDto) =>
    api.post<StudioMemberDto>(`/studios/${studioId}/members`, dto),
  updateMemberRole: (studioId: string, userId: string, dto: UpdateStudioMemberRoleDto) =>
    api.patch<StudioMemberDto>(`/studios/${studioId}/members/${userId}`, dto),
  removeMember: (studioId: string, userId: string) =>
    api.delete<void>(`/studios/${studioId}/members/${userId}`),
};
