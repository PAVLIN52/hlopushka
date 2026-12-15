import { StorageProvider } from '@hlopushka/shared';

const SIZE_UNITS = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'] as const;
const KIBIBYTE = 1024;

/** Визуальная категория вложения для выбора иконки и подписи в интерфейсе. */
export type AttachmentKind = 'link' | 'video' | 'image' | 'audio' | 'pdf' | 'file';

/**
 * Форматирует размер файла в байтах в человекочитаемую строку на русском:
 * `0 Б`, `512 Б`, `1.2 КБ`, `4.6 МБ`, `1.5 ГБ`.
 */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 Б';
  }

  if (bytes < KIBIBYTE) {
    return `${Math.floor(bytes)} ${SIZE_UNITS[0]}`;
  }

  let value = bytes;
  let unitIndex = 0;

  while (value >= KIBIBYTE && unitIndex < SIZE_UNITS.length - 1) {
    value /= KIBIBYTE;
    unitIndex += 1;
  }

  let rounded = Number(value.toFixed(1));
  if (rounded >= KIBIBYTE && unitIndex < SIZE_UNITS.length - 1) {
    rounded = Number((rounded / KIBIBYTE).toFixed(1));
    unitIndex += 1;
  }

  const formatted = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${formatted} ${SIZE_UNITS[unitIndex]}`;
}

/**
 * Проверяет, что строка является валидным HTTP/HTTPS-URL (с непустым хостом).
 * Отклоняет `javascript:`, `data:`, `ftp:`, `file:` и относительные пути.
 */
export function isValidHttpUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;

  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

/**
 * Определяет категорию вложения по MIME-типу и провайдеру хранения.
 * Внешние ссылки (`StorageProvider.EXTERNAL_LINK`) всегда имеют категорию `'link'`.
 */
export function getAttachmentKind(mimeType: string, provider: StorageProvider): AttachmentKind {
  if (provider === StorageProvider.EXTERNAL_LINK) {
    return 'link';
  }

  const normalized = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (normalized.startsWith('video/')) return 'video';
  if (normalized.startsWith('image/')) return 'image';
  if (normalized.startsWith('audio/')) return 'audio';
  if (normalized === 'application/pdf') return 'pdf';
  return 'file';
}
