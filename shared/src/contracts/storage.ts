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
  /** Относительный путь файла внутри загруженной папки (например, «День 1/Камера A/A001.mp4»). */
  relativePath: string | null;
  /** Ссылка на корневую загруженную папку на Google Диске (если файл загружен в составе папки). */
  folderWebViewLink: string | null;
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

/** Тело запроса на открытие resumable-сессии прямой загрузки файла (в том числе из папки). */
export interface InitResumableUploadDto {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  taskId?: string;
  inboxItemId?: string;
  /** Относительный путь файла при загрузке папки (например, «День 1/Камера A/A001.mp4»). */
  relativePath?: string;
}

/** Параметры открытой resumable-сессии для прямой чанковой загрузки файла из браузера. */
export interface ResumableUploadSessionDto {
  sessionId: string;
  provider: StorageProvider;
  uploadUrl: string;
  /** `true`, если браузер шлёт чанки напрямую в Google Диск, `false` — в локальный dev-эндпоинт сервера. */
  directToProvider: boolean;
  chunkSizeBytes: number;
  folderWebViewLink: string | null;
  expiresAt: string;
}

/** Тело запроса на подтверждение завершения resumable-загрузки и создание записи вложения. */
export interface CompleteResumableUploadDto {
  /** Идентификатор файла, возвращённый Google Диском после завершения финального чанка. */
  providerFileId?: string;
}
