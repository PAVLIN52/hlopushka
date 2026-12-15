import { describe, expect, it } from 'vitest';

import { StorageProvider } from '@hlopushka/shared';

import { formatFileSize, getAttachmentKind, isValidHttpUrl } from './format-file-size';

describe('formatFileSize', () => {
  it('возвращает "0 Б" для нуля, отрицательных и некорректных значений', () => {
    expect(formatFileSize(0)).toBe('0 Б');
    expect(formatFileSize(-1)).toBe('0 Б');
    expect(formatFileSize(-1024)).toBe('0 Б');
    expect(formatFileSize(Number.NaN)).toBe('0 Б');
    expect(formatFileSize(Number.POSITIVE_INFINITY)).toBe('0 Б');
    expect(formatFileSize(Number.NEGATIVE_INFINITY)).toBe('0 Б');
  });

  it('форматирует значения меньше 1 КБ в байтах без дробной части', () => {
    expect(formatFileSize(1)).toBe('1 Б');
    expect(formatFileSize(512)).toBe('512 Б');
    expect(formatFileSize(1023)).toBe('1023 Б');
    expect(formatFileSize(99.9)).toBe('99 Б');
  });

  it('форматирует килобайты, мегабайты, гигабайты и терабайты с округлением до десятых', () => {
    expect(formatFileSize(1024)).toBe('1 КБ');
    expect(formatFileSize(1229)).toBe('1.2 КБ');
    expect(formatFileSize(1024 * 1024)).toBe('1 МБ');
    expect(formatFileSize(Math.round(4.6 * 1024 * 1024))).toBe('4.6 МБ');
    expect(formatFileSize(Math.round(1.5 * 1024 ** 3))).toBe('1.5 ГБ');
    expect(formatFileSize(1024 ** 4)).toBe('1 ТБ');
    expect(formatFileSize(Math.round(2.3 * 1024 ** 4))).toBe('2.3 ТБ');
  });

  it('корректно переходит к следующей единице измерения на границе округления', () => {
    // 1023.96 КБ при округлении до 1 знака даёт 1024.0 КБ → должно стать 1 МБ.
    expect(formatFileSize(Math.round(1023.96 * 1024))).toBe('1 МБ');
  });
});

describe('isValidHttpUrl', () => {
  it('принимает валидные http и https ссылки', () => {
    expect(isValidHttpUrl('https://drive.google.com/file/d/123/view')).toBe(true);
    expect(isValidHttpUrl('http://localhost:3000/materials?page=2#top')).toBe(true);
    expect(isValidHttpUrl('  https://frame.io/presentations/abc  ')).toBe(true);
    expect(isValidHttpUrl('HTTP://EXAMPLE.COM/path')).toBe(true);
  });

  it('отклоняет пустые строки, не-URL и небезопасные или неподдерживаемые схемы', () => {
    expect(isValidHttpUrl('')).toBe(false);
    expect(isValidHttpUrl('   ')).toBe(false);
    expect(isValidHttpUrl('drive.google.com/file/123')).toBe(false);
    expect(isValidHttpUrl('/relative/path')).toBe(false);
    expect(isValidHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isValidHttpUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isValidHttpUrl('ftp://files.example.com/raw.mov')).toBe(false);
    expect(isValidHttpUrl('file:///etc/passwd')).toBe(false);
    expect(isValidHttpUrl('mailto:director@studio.ru')).toBe(false);
    expect(isValidHttpUrl('https://')).toBe(false);
  });
});

describe('getAttachmentKind', () => {
  it('всегда возвращает "link" для провайдера EXTERNAL_LINK независимо от MIME-типа', () => {
    expect(getAttachmentKind('text/uri-list', StorageProvider.EXTERNAL_LINK)).toBe('link');
    expect(getAttachmentKind('video/mp4', StorageProvider.EXTERNAL_LINK)).toBe('link');
    expect(getAttachmentKind('', StorageProvider.EXTERNAL_LINK)).toBe('link');
  });

  it('распознаёт видео, изображения, аудио и PDF для облачных и локальных файлов', () => {
    expect(getAttachmentKind('video/mp4', StorageProvider.GOOGLE_DRIVE)).toBe('video');
    expect(getAttachmentKind('VIDEO/QUICKTIME', StorageProvider.LOCAL_DEV)).toBe('video');
    expect(getAttachmentKind('image/png', StorageProvider.GOOGLE_DRIVE)).toBe('image');
    expect(getAttachmentKind('image/jpeg; charset=binary', StorageProvider.LOCAL_DEV)).toBe(
      'image',
    );
    expect(getAttachmentKind('audio/wav', StorageProvider.GOOGLE_DRIVE)).toBe('audio');
    expect(getAttachmentKind('audio/mpeg', StorageProvider.LOCAL_DEV)).toBe('audio');
    expect(getAttachmentKind('application/pdf', StorageProvider.GOOGLE_DRIVE)).toBe('pdf');
    expect(getAttachmentKind('  Application/PDF; name="script.pdf" ', StorageProvider.LOCAL_DEV)).toBe(
      'pdf',
    );
  });

  it('возвращает "file" для прочих и неизвестных MIME-типов', () => {
    expect(getAttachmentKind('application/octet-stream', StorageProvider.GOOGLE_DRIVE)).toBe(
      'file',
    );
    expect(getAttachmentKind('application/zip', StorageProvider.LOCAL_DEV)).toBe('file');
    expect(getAttachmentKind('text/plain', StorageProvider.GOOGLE_DRIVE)).toBe('file');
    expect(getAttachmentKind('', StorageProvider.LOCAL_DEV)).toBe('file');
  });
});
