import type { AttachmentDto } from '@hlopushka/shared';

import { formatFileSize } from './format-file-size';
import type {
  AttachmentFolderGroup,
  ExtractedFilesResult,
  QueuedFileInput,
} from './upload-types';

const IGNORED_SYSTEM_FILE_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);
const IGNORED_SYSTEM_DIRECTORY = '__MACOSX';

/** Файл из `<input webkitdirectory>` с нестандартным полем `webkitRelativePath`. */
type FileWithRelativePath = File & { readonly webkitRelativePath?: string };

/** Базовый интерфейс элемента файловой системы из `DataTransferItem.webkitGetAsEntry()`. */
interface WebkitFileSystemEntry {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly name: string;
  readonly fullPath?: string;
}

/** Файловый элемент WebKit FileSystem API. */
interface WebkitFileSystemFileEntry extends WebkitFileSystemEntry {
  readonly isFile: true;
  file(
    successCallback: (file: File) => void,
    errorCallback?: (error: DOMException) => void,
  ): void;
}

/** Потоковый ридер директории WebKit FileSystem API (отдаёт не более 100 записей за вызов). */
interface WebkitFileSystemDirectoryReader {
  readEntries(
    successCallback: (entries: WebkitFileSystemEntry[]) => void,
    errorCallback?: (error: DOMException) => void,
  ): void;
}

/** Элемент директории WebKit FileSystem API. */
interface WebkitFileSystemDirectoryEntry extends WebkitFileSystemEntry {
  readonly isDirectory: true;
  createReader(): WebkitFileSystemDirectoryReader;
}

/** Упрощённое представление `DataTransferItem` с опциональным методом `webkitGetAsEntry()`. */
interface DataTransferItemWithEntry {
  readonly webkitGetAsEntry?: () => WebkitFileSystemEntry | null;
}

/** Нормализует разделители пути к `/` и убирает ведущие слэши. */
function normalizeRelativePath(rawPath: string | null | undefined): string | undefined {
  if (!rawPath) return undefined;
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  return normalized.length > 0 ? normalized : undefined;
}

/** Возвращает первый сегмент пути, если путь содержит `/`, иначе `null`. */
function extractTopFolderSegment(rawPath: string | null | undefined): string | null {
  const normalized = normalizeRelativePath(rawPath);
  if (!normalized || !normalized.includes('/')) return null;
  const slashIndex = normalized.indexOf('/');
  const segment = normalized.slice(0, slashIndex).trim();
  return segment.length > 0 ? segment : null;
}

/** Проверяет, что элемент WebKit-дерева является файлом. */
function isFileEntry(entry: WebkitFileSystemEntry): entry is WebkitFileSystemFileEntry {
  return entry.isFile;
}

/** Проверяет, что элемент WebKit-дерева является директорией. */
function isDirectoryEntry(entry: WebkitFileSystemEntry): entry is WebkitFileSystemDirectoryEntry {
  return entry.isDirectory;
}

/** Читает объект `File` из `FileSystemFileEntry`. */
function readFileEntry(entry: WebkitFileSystemFileEntry): Promise<File> {
  return new Promise<File>((resolve, reject) => {
    entry.file(resolve, reject);
  });
}

/** Читает одну порцию записей из `FileSystemDirectoryReader`. */
function readDirectoryBatch(
  reader: WebkitFileSystemDirectoryReader,
): Promise<WebkitFileSystemEntry[]> {
  return new Promise<WebkitFileSystemEntry[]>((resolve, reject) => {
    reader.readEntries(resolve, reject);
  });
}

/** Читает все записи директории в цикле до пустой порции (Chrome отдаёт максимум 100 за раз). */
async function readAllDirectoryEntries(
  directory: WebkitFileSystemDirectoryEntry,
): Promise<WebkitFileSystemEntry[]> {
  const reader = directory.createReader();
  const allEntries: WebkitFileSystemEntry[] = [];

  while (true) {
    const batch = await readDirectoryBatch(reader);
    if (batch.length === 0) break;
    allEntries.push(...batch);
  }

  return allEntries;
}

/**
 * Определяет, является ли файл системным мусором ОС (`.DS_Store`, `Thumbs.db`, `desktop.ini`,
 * macOS resource fork `._*` или любой файл внутри каталога `__MACOSX`).
 */
export function isIgnoredSystemFile(fileName: string, relativePath?: string): boolean {
  const trimmedName = fileName.trim();
  if (
    IGNORED_SYSTEM_FILE_NAMES.has(trimmedName.toLowerCase()) ||
    trimmedName.startsWith('._')
  ) {
    return true;
  }

  const normalizedPath = normalizeRelativePath(relativePath);
  if (!normalizedPath) return false;

  const segments = normalizedPath.split('/');
  for (const segment of segments) {
    if (segment === IGNORED_SYSTEM_DIRECTORY) {
      return true;
    }
  }

  const lastSegment = segments[segments.length - 1] ?? '';
  return (
    IGNORED_SYSTEM_FILE_NAMES.has(lastSegment.toLowerCase()) || lastSegment.startsWith('._')
  );
}

/**
 * Извлекает список файлов для загрузки из `<input multiple>` или `<input webkitdirectory>`.
 * Отфильтровывает системные файлы и пустые файлы (0 байт), сохраняя `relativePath` только при наличии `/`.
 */
export function extractQueuedFilesFromFileList(
  fileList: FileList | readonly File[],
): ExtractedFilesResult {
  const files: QueuedFileInput[] = [];
  let skippedSystemFiles = 0;
  let skippedEmptyFiles = 0;

  for (const rawFile of Array.from(fileList)) {
    const file = rawFile as FileWithRelativePath;
    const normalizedPath = normalizeRelativePath(file.webkitRelativePath);
    const relativePath =
      normalizedPath && normalizedPath.includes('/') ? normalizedPath : undefined;

    if (isIgnoredSystemFile(file.name, relativePath)) {
      skippedSystemFiles += 1;
      continue;
    }

    if (file.size <= 0) {
      skippedEmptyFiles += 1;
      continue;
    }

    files.push(relativePath ? { file, relativePath } : { file });
  }

  return { files, skippedSystemFiles, skippedEmptyFiles };
}

/**
 * Рекурсивно извлекает файлы и вложенные папки из события перетаскивания (`DataTransfer`).
 * Использует `webkitGetAsEntry()` с полным обходом порций `readEntries()`, а при недоступности
 * API откатывается к `dataTransfer.files`.
 */
export async function extractQueuedFilesFromDataTransfer(
  dataTransfer: DataTransfer,
): Promise<ExtractedFilesResult> {
  const rootEntries: WebkitFileSystemEntry[] = [];
  let hasEntryApi = false;

  if (dataTransfer.items && dataTransfer.items.length > 0) {
    // Собираем все entries синхронно до первого await, иначе браузер очистит dataTransfer.items.
    for (let i = 0; i < dataTransfer.items.length; i += 1) {
      const item = dataTransfer.items[i] as DataTransferItemWithEntry | undefined;
      if (!item || typeof item.webkitGetAsEntry !== 'function') continue;
      hasEntryApi = true;
      const entry = item.webkitGetAsEntry();
      if (entry) {
        rootEntries.push(entry);
      }
    }
  }

  if (!hasEntryApi || rootEntries.length === 0) {
    return extractQueuedFilesFromFileList(dataTransfer.files ?? []);
  }

  const files: QueuedFileInput[] = [];
  let skippedSystemFiles = 0;
  let skippedEmptyFiles = 0;

  const walkEntry = async (entry: WebkitFileSystemEntry, parentPath: string): Promise<void> => {
    const currentPath = parentPath ? `${parentPath}/${entry.name}` : entry.name;

    if (isFileEntry(entry)) {
      const file = await readFileEntry(entry);
      const normalizedPath = normalizeRelativePath(currentPath);
      const relativePath =
        normalizedPath && normalizedPath.includes('/') ? normalizedPath : undefined;

      if (isIgnoredSystemFile(file.name, relativePath)) {
        skippedSystemFiles += 1;
        return;
      }

      if (file.size <= 0) {
        skippedEmptyFiles += 1;
        return;
      }

      files.push(relativePath ? { file, relativePath } : { file });
      return;
    }

    if (isDirectoryEntry(entry)) {
      const children = await readAllDirectoryEntries(entry);
      for (const child of children) {
        await walkEntry(child, currentPath);
      }
    }
  };

  for (const entry of rootEntries) {
    await walkEntry(entry, '');
  }

  return { files, skippedSystemFiles, skippedEmptyFiles };
}

/**
 * Возвращает имя общей корневой папки, если все переданные файлы принадлежат одной папке
 * (каждый файл имеет `relativePath` с `/` и один и тот же первый сегмент пути), иначе `null`.
 */
export function detectTopFolderName(files: readonly QueuedFileInput[]): string | null {
  if (files.length === 0) return null;

  let topFolder: string | null = null;

  for (const item of files) {
    const segment = extractTopFolderSegment(item.relativePath);
    if (!segment) return null;

    if (topFolder === null) {
      topFolder = segment;
    } else if (topFolder !== segment) {
      return null;
    }
  }

  return topFolder;
}

/**
 * Группирует вложения, имеющие `relativePath` с `/`, по первому сегменту пути (`folderName`),
 * сохраняя порядок первого появления, выбирая первую непустую ссылку на папку и суммируя размер.
 * Вложения без пути папки попадают в `standalone`.
 */
export function groupAttachmentsByFolder(attachments: readonly AttachmentDto[]): {
  folders: AttachmentFolderGroup[];
  standalone: AttachmentDto[];
} {
  const folderMap = new Map<
    string,
    {
      folderName: string;
      folderWebViewLink: string | null;
      items: AttachmentDto[];
      totalBytes: number;
    }
  >();
  const standalone: AttachmentDto[] = [];

  for (const attachment of attachments) {
    const folderName = extractTopFolderSegment(attachment.relativePath);
    if (!folderName) {
      standalone.push(attachment);
      continue;
    }

    let group = folderMap.get(folderName);
    if (!group) {
      group = {
        folderName,
        folderWebViewLink: attachment.folderWebViewLink ?? null,
        items: [],
        totalBytes: 0,
      };
      folderMap.set(folderName, group);
    } else if (!group.folderWebViewLink && attachment.folderWebViewLink) {
      group.folderWebViewLink = attachment.folderWebViewLink;
    }

    group.items.push(attachment);
    group.totalBytes += attachment.sizeBytes;
  }

  return {
    folders: Array.from(folderMap.values()),
    standalone,
  };
}

/** Форматирует скорость загрузки в байтах в секунду (например, `0 Б/с`, `512 КБ/с`, `18.4 МБ/с`). */
export function formatUploadSpeed(bytesPerSec: number): string {
  return `${formatFileSize(bytesPerSec)}/с`;
}

/**
 * Форматирует оценку оставшегося времени загрузки в человекочитаемую строку на русском:
 * `~12 сек`, `~2 мин 5 сек`, `~2 мин`, `~1 ч 15 мин`.
 * Возвращает `null` для `null`, нечисловых и неположительных значений.
 */
export function formatEta(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }

  const totalSeconds = Math.ceil(seconds);

  if (totalSeconds < 60) {
    return `~${totalSeconds} сек`;
  }

  if (totalSeconds < 3600) {
    const minutes = Math.floor(totalSeconds / 60);
    const remainingSeconds = totalSeconds % 60;
    return remainingSeconds > 0 ? `~${minutes} мин ${remainingSeconds} сек` : `~${minutes} мин`;
  }

  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  return minutes > 0 ? `~${hours} ч ${minutes} мин` : `~${hours} ч`;
}
