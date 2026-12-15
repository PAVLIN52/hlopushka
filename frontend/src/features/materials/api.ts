import type {
  ApiError,
  AttachmentDto,
  CompleteResumableUploadDto,
  ConvertInboxItemResultDto,
  ConvertInboxItemToTaskDto,
  CreateExternalLinkAttachmentDto,
  CreateInboxItemDto,
  GoogleAuthUrlDto,
  InboxItemDto,
  InboxStatus,
  InitResumableUploadDto,
  ResumableUploadSessionDto,
  StudioStorageStatusDto,
  UpdateInboxItemDto,
} from '@hlopushka/shared';

import { api, API_URL, ApiRequestError, refreshSession } from '@/lib/api-client';

/** Собирает query-строку из заданных (непустых) строковых параметров. */
function buildQuery(params?: Record<string, string | undefined>): string {
  if (!params) return '';
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

/** Преобразует ошибочный HTTP-ответ загрузки файла в `ApiRequestError`. */
async function toUploadError(response: Response): Promise<ApiRequestError> {
  const body = (await response.json().catch(() => null)) as ApiError | null;
  return new ApiRequestError(
    response.status,
    body?.code ?? 'NETWORK',
    body?.message ?? 'Не удалось загрузить файл',
    body?.value,
  );
}

/** Статус подключения облачного хранилища студии. */
export function getStudioStorageStatus(studioId: string): Promise<StudioStorageStatusDto> {
  return api.get<StudioStorageStatusDto>(`/studios/${studioId}/storage`);
}

/** URL для запуска OAuth2-авторизации Google Диска студии (только руководитель). */
export function getGoogleDriveAuthUrl(studioId: string): Promise<GoogleAuthUrlDto> {
  return api.get<GoogleAuthUrlDto>(`/studios/${studioId}/storage/google/auth-url`);
}

/** Отключение облачного хранилища студии (только руководитель). */
export function disconnectStudioStorage(studioId: string): Promise<void> {
  return api.delete<void>(`/studios/${studioId}/storage`);
}

/** Список материалов в «Пачке» проекта с опциональным фильтром по статусу. */
export function getProjectInbox(projectId: string, status?: InboxStatus): Promise<InboxItemDto[]> {
  return api.get<InboxItemDto[]>(`/projects/${projectId}/inbox${buildQuery({ status })}`);
}

/** Добавление материала в «Пачку» проекта вручную. */
export function createInboxItem(
  projectId: string,
  dto: CreateInboxItemDto,
): Promise<InboxItemDto> {
  return api.post<InboxItemDto>(`/projects/${projectId}/inbox`, dto);
}

/** Обновление полей или статуса материала в «Пачке» (только руководитель). */
export function updateInboxItem(
  projectId: string,
  itemId: string,
  dto: UpdateInboxItemDto,
): Promise<InboxItemDto> {
  return api.patch<InboxItemDto>(`/projects/${projectId}/inbox/${itemId}`, dto);
}

/** Удаление материала из «Пачки» проекта (только руководитель). */
export function deleteInboxItem(projectId: string, itemId: string): Promise<void> {
  return api.delete<void>(`/projects/${projectId}/inbox/${itemId}`);
}

/** Конвертация материала «Пачки» в задачу на канбан-доске (только руководитель). */
export function convertInboxItemToTask(
  projectId: string,
  itemId: string,
  dto: ConvertInboxItemToTaskDto = {},
): Promise<ConvertInboxItemResultDto> {
  return api.post<ConvertInboxItemResultDto>(
    `/projects/${projectId}/inbox/${itemId}/convert-to-task`,
    dto,
  );
}

/** Список вложений проекта с опциональной фильтрацией по задаче или материалу. */
export function getProjectAttachments(
  projectId: string,
  params?: { taskId?: string; inboxItemId?: string },
): Promise<AttachmentDto[]> {
  return api.get<AttachmentDto[]>(`/projects/${projectId}/attachments${buildQuery(params)}`);
}

/**
 * Загрузка файла в облачное хранилище проекта через `multipart/form-data`.
 * При ответе 401 один раз обновляет сессию через `/auth/refresh` и повторяет отправку.
 */
export async function uploadProjectAttachment(
  projectId: string,
  file: File,
  options?: { taskId?: string; inboxItemId?: string },
): Promise<AttachmentDto> {
  const send = async (retry: boolean): Promise<AttachmentDto> => {
    const formData = new FormData();
    formData.append('file', file);
    if (options?.taskId) formData.append('taskId', options.taskId);
    if (options?.inboxItemId) formData.append('inboxItemId', options.inboxItemId);

    const response = await fetch(`${API_URL}/projects/${projectId}/attachments/upload`, {
      method: 'POST',
      credentials: 'include',
      body: formData,
    });

    if (response.status === 401 && retry) {
      if (await refreshSession()) return send(false);
    }

    if (!response.ok) throw await toUploadError(response);
    return (await response.json()) as AttachmentDto;
  };

  return send(true);
}

/** Прикрепление внешней ссылки к проекту, задаче или материалу. */
export function createExternalLinkAttachment(
  projectId: string,
  dto: CreateExternalLinkAttachmentDto,
): Promise<AttachmentDto> {
  return api.post<AttachmentDto>(`/projects/${projectId}/attachments/link`, dto);
}

/** Удаление вложения проекта (только руководитель). */
export function deleteProjectAttachment(projectId: string, attachmentId: string): Promise<void> {
  return api.delete<void>(`/projects/${projectId}/attachments/${attachmentId}`);
}

/** Удаление загруженной папки целиком вместе с её файлами в облаке (только руководитель). */
export function deleteProjectFolderAttachments(
  projectId: string,
  params: { folderName: string; taskId?: string; inboxItemId?: string },
): Promise<void> {
  return api.delete<void>(`/projects/${projectId}/attachments/folder${buildQuery(params)}`);
}

/** Открытие resumable-сессии для прямой чанковой загрузки файла в облако проекта. */
export function initResumableUpload(
  projectId: string,
  dto: InitResumableUploadDto,
): Promise<ResumableUploadSessionDto> {
  return api.post<ResumableUploadSessionDto>(
    `/projects/${projectId}/attachments/upload-sessions`,
    dto,
  );
}

/** Подтверждение завершения resumable-загрузки и создание записи вложения в БД. */
export function completeResumableUpload(
  projectId: string,
  sessionId: string,
  dto?: CompleteResumableUploadDto,
): Promise<AttachmentDto> {
  return api.post<AttachmentDto>(
    `/projects/${projectId}/attachments/upload-sessions/${sessionId}/complete`,
    dto ?? {},
  );
}

/** Отмена активной resumable-сессии загрузки и очистка временных данных на сервере/в облаке. */
export function abortResumableUpload(projectId: string, sessionId: string): Promise<void> {
  return api.delete<void>(`/projects/${projectId}/attachments/upload-sessions/${sessionId}`);
}
