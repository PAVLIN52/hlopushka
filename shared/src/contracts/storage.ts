import type { StorageProvider } from '../enums';

/** Статус подключения облачного хранилища студии (токены никогда не отдаются). */
export interface StudioStorageStatusDto {
  connected: boolean;
  provider: StorageProvider;
  accountEmail: string | null;
  rootFolderName: string | null;
  oauthConfigured: boolean;
  connectedAt: string | null;
}

/** URL для запуска Google OAuth2 авторизации студии. */
export interface GoogleAuthUrlDto {
  authUrl: string;
}

/** Вложение (файл в облаке или внешняя ссылка), прикреплённое к проекту, задаче или материалу. */
export interface AttachmentDto {
  id: string;
  projectId: string;
  taskId: string | null;
  inboxItemId: string | null;
  provider: StorageProvider;
  providerFileId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  webViewLink: string;
  uploadedBy: { id: string; name: string };
  createdAt: string;
}

/** Тело запроса на прикрепление внешней ссылки (Google Диск, Яндекс Диск, Frame.io и т.п.). */
export interface CreateExternalLinkAttachmentDto {
  name: string;
  url: string;
  taskId?: string;
  inboxItemId?: string;
}
