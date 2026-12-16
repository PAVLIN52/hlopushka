import type { StudioAiStatusDto, UpsertStudioAiKeyDto } from '@hlopushka/shared';

import { api } from '@/lib/api-client';

/** Возвращает статус подключения Gemini API (BYOK) для студии без передачи самого ключа. */
export function getStudioAiStatus(studioId: string): Promise<StudioAiStatusDto> {
  return api.get<StudioAiStatusDto>(`/studios/${studioId}/ai`);
}

/** Проверяет и сохраняет зашифрованный Gemini API-ключ студии (только руководитель). */
export function saveStudioAiKey(
  studioId: string,
  dto: UpsertStudioAiKeyDto,
): Promise<StudioAiStatusDto> {
  return api.put<StudioAiStatusDto>(`/studios/${studioId}/ai`, dto);
}

/** Удаляет собственный Gemini API-ключ студии (только руководитель). */
export function deleteStudioAiKey(studioId: string): Promise<void> {
  return api.delete<void>(`/studios/${studioId}/ai`);
}
