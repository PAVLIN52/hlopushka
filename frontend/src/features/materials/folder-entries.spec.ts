import { describe, expect, it } from 'vitest';

import { StorageProvider, type AttachmentDto } from '@hlopushka/shared';

import {
  detectTopFolderName,
  extractQueuedFilesFromDataTransfer,
  extractQueuedFilesFromFileList,
  formatEta,
  formatUploadSpeed,
  groupAttachmentsByFolder,
  isIgnoredSystemFile,
} from './folder-entries';
import type { QueuedFileInput } from './upload-types';

/** Создаёт тестовый `File` заданного размера и с опциональным `webkitRelativePath`. */
function makeFile(name: string, size: number, webkitRelativePath?: string): File {
  const file = new File([new Uint8Array(size)], name, { type: 'video/mp4' });
  if (webkitRelativePath !== undefined) {
    Object.defineProperty(file, 'webkitRelativePath', {
      value: webkitRelativePath,
      configurable: true,
    });
  }
  return file;
}

/** Создаёт тестовое вложение `AttachmentDto` с переопределяемыми полями. */
function makeAttachment(overrides: Partial<AttachmentDto>): AttachmentDto {
  return {
    id: 'att-1',
    projectId: 'proj-1',
    taskId: null,
    inboxItemId: null,
    provider: StorageProvider.GOOGLE_DRIVE,
    providerFileId: 'drive-1',
    name: 'A001.mp4',
    relativePath: null,
    folderWebViewLink: null,
    mimeType: 'video/mp4',
    sizeBytes: 1024,
    webViewLink: 'https://drive.google.com/file/d/drive-1/view',
    uploadedBy: { id: 'u-1', name: 'Оператор' },
    createdAt: '2026-12-15T10:00:00.000Z',
    ...overrides,
  };
}

describe('isIgnoredSystemFile', () => {
  it('распознаёт системные файлы ОС и macOS resource fork', () => {
    expect(isIgnoredSystemFile('.DS_Store')).toBe(true);
    expect(isIgnoredSystemFile('.ds_store')).toBe(true);
    expect(isIgnoredSystemFile('Thumbs.db')).toBe(true);
    expect(isIgnoredSystemFile('thumbs.db')).toBe(true);
    expect(isIgnoredSystemFile('desktop.ini')).toBe(true);
    expect(isIgnoredSystemFile('Desktop.INI')).toBe(true);
    expect(isIgnoredSystemFile('._A001.mp4')).toBe(true);
  });

  it('распознаёт файлы внутри служебного каталога __MACOSX', () => {
    expect(isIgnoredSystemFile('A001.mp4', '__MACOSX/A001.mp4')).toBe(true);
    expect(isIgnoredSystemFile('A001.mp4', 'День 1/__MACOSX/Камера A/A001.mp4')).toBe(true);
    expect(isIgnoredSystemFile('A001.mp4', 'День 1\\__MACOSX\\A001.mp4')).toBe(true);
  });

  it('пропускает обычные медиа- и проектные файлы', () => {
    expect(isIgnoredSystemFile('A001.mp4')).toBe(false);
    expect(isIgnoredSystemFile('A001.mp4', 'День 1/Камера A/A001.mp4')).toBe(false);
    expect(isIgnoredSystemFile('clip._final.mov', 'День 1/clip._final.mov')).toBe(false);
    expect(isIgnoredSystemFile('.gitignore')).toBe(false);
  });
});

describe('extractQueuedFilesFromFileList', () => {
  it('сохраняет relativePath только при наличии / и фильтрует системные и пустые файлы', () => {
    const validFolderFile = makeFile('A001.mp4', 2048, 'День 1/Камера A/A001.mp4');
    const standaloneFile = makeFile('script.pdf', 512);
    const singleSegmentRelative = makeFile('notes.txt', 128, 'notes.txt');
    const dsStore = makeFile('.DS_Store', 0, 'День 1/.DS_Store');
    const appleDouble = makeFile('._A001.mp4', 4096, 'День 1/Камера A/._A001.mp4');
    const macosxFile = makeFile('B001.mp4', 1024, 'День 1/__MACOSX/B001.mp4');
    const emptyFile = makeFile('empty.mp4', 0, 'День 1/empty.mp4');

    const result = extractQueuedFilesFromFileList([
      validFolderFile,
      standaloneFile,
      singleSegmentRelative,
      dsStore,
      appleDouble,
      macosxFile,
      emptyFile,
    ]);

    expect(result.skippedSystemFiles).toBe(3);
    expect(result.skippedEmptyFiles).toBe(1);
    expect(result.files).toEqual([
      { file: validFolderFile, relativePath: 'День 1/Камера A/A001.mp4' },
      { file: standaloneFile },
      { file: singleSegmentRelative },
    ]);
  });
});

describe('extractQueuedFilesFromDataTransfer', () => {
  it('рекурсивно обходит папки через webkitGetAsEntry с многопорционным readEntries', async () => {
    const file1 = makeFile('A001.mp4', 100);
    const file2 = makeFile('A002.mp4', 200);
    const dsStore = makeFile('.DS_Store', 50);
    const empty = makeFile('zero.mov', 0);

    const makeFileEntry = (file: File) => ({
      isFile: true as const,
      isDirectory: false as const,
      name: file.name,
      file: (cb: (f: File) => void) => cb(file),
    });

    const subDirBatches = [[makeFileEntry(file1)], [makeFileEntry(file2), makeFileEntry(dsStore)], []];
    let subBatchIdx = 0;
    const subDirEntry = {
      isFile: false as const,
      isDirectory: true as const,
      name: 'Камера A',
      createReader: () => ({
        readEntries: (cb: (entries: unknown[]) => void) => {
          cb(subDirBatches[subBatchIdx++] ?? []);
        },
      }),
    };

    const rootBatches = [[subDirEntry, makeFileEntry(empty)], []];
    let rootBatchIdx = 0;
    const rootDirEntry = {
      isFile: false as const,
      isDirectory: true as const,
      name: 'День 1',
      createReader: () => ({
        readEntries: (cb: (entries: unknown[]) => void) => {
          cb(rootBatches[rootBatchIdx++] ?? []);
        },
      }),
    };

    const mockDataTransfer = {
      items: [{ webkitGetAsEntry: () => rootDirEntry }],
      files: [],
    } as unknown as DataTransfer;

    const result = await extractQueuedFilesFromDataTransfer(mockDataTransfer);

    expect(result.skippedSystemFiles).toBe(1);
    expect(result.skippedEmptyFiles).toBe(1);
    expect(result.files).toEqual([
      { file: file1, relativePath: 'День 1/Камера A/A001.mp4' },
      { file: file2, relativePath: 'День 1/Камера A/A002.mp4' },
    ]);
  });

  it('откатывается к dataTransfer.files, если webkitGetAsEntry недоступен', async () => {
    const standalone = makeFile('clip.mp4', 512);
    const mockDataTransfer = {
      items: [],
      files: [standalone],
    } as unknown as DataTransfer;

    const result = await extractQueuedFilesFromDataTransfer(mockDataTransfer);
    expect(result.files).toEqual([{ file: standalone }]);
    expect(result.skippedEmptyFiles).toBe(0);
    expect(result.skippedSystemFiles).toBe(0);
  });
});

describe('detectTopFolderName', () => {
  it('возвращает имя общей корневой папки, если все файлы находятся внутри неё', () => {
    const files: QueuedFileInput[] = [
      { file: makeFile('A001.mp4', 100), relativePath: 'День 1/Камера A/A001.mp4' },
      { file: makeFile('B001.mp4', 100), relativePath: 'День 1/Камера B/B001.mp4' },
    ];
    expect(detectTopFolderName(files)).toBe('День 1');
  });

  it('возвращает null для пустого списка, разных папок или при наличии одиночных файлов', () => {
    expect(detectTopFolderName([])).toBeNull();
    expect(detectTopFolderName([{ file: makeFile('a.mp4', 100) }])).toBeNull();
    expect(
      detectTopFolderName([
        { file: makeFile('a.mp4', 100), relativePath: 'День 1/a.mp4' },
        { file: makeFile('b.mp4', 100), relativePath: 'День 2/b.mp4' },
      ]),
    ).toBeNull();
    expect(
      detectTopFolderName([
        { file: makeFile('a.mp4', 100), relativePath: 'День 1/a.mp4' },
        { file: makeFile('loose.mp4', 100) },
      ]),
    ).toBeNull();
  });
});

describe('groupAttachmentsByFolder', () => {
  it('группирует вложения по первому сегменту, сохраняя порядок, ссылку на папку и сумму байт', () => {
    const a1 = makeAttachment({
      id: '1',
      name: 'A001.mp4',
      relativePath: 'День 1/Камера A/A001.mp4',
      folderWebViewLink: null,
      sizeBytes: 1000,
    });
    const standalone1 = makeAttachment({
      id: '2',
      name: 'script.pdf',
      relativePath: null,
      sizeBytes: 500,
    });
    const b1 = makeAttachment({
      id: '3',
      name: 'C001.mp4',
      relativePath: 'День 2/C001.mp4',
      folderWebViewLink: 'https://drive.google.com/drive/folders/day2',
      sizeBytes: 3000,
    });
    const a2 = makeAttachment({
      id: '4',
      name: 'A002.mp4',
      relativePath: 'День 1/Камера B/A002.mp4',
      folderWebViewLink: 'https://drive.google.com/drive/folders/day1',
      sizeBytes: 2500,
    });
    const standalone2 = makeAttachment({
      id: '5',
      name: 'no-slash.mp4',
      relativePath: 'no-slash.mp4',
      sizeBytes: 700,
    });

    const grouped = groupAttachmentsByFolder([a1, standalone1, b1, a2, standalone2]);

    expect(grouped.standalone).toEqual([standalone1, standalone2]);
    expect(grouped.folders).toEqual([
      {
        folderName: 'День 1',
        folderWebViewLink: 'https://drive.google.com/drive/folders/day1',
        items: [a1, a2],
        totalBytes: 3500,
      },
      {
        folderName: 'День 2',
        folderWebViewLink: 'https://drive.google.com/drive/folders/day2',
        items: [b1],
        totalBytes: 3000,
      },
    ]);
  });
});

describe('formatUploadSpeed', () => {
  it('форматирует скорость в байтах, килобайтах и мегабайтах в секунду', () => {
    expect(formatUploadSpeed(0)).toBe('0 Б/с');
    expect(formatUploadSpeed(-100)).toBe('0 Б/с');
    expect(formatUploadSpeed(Number.NaN)).toBe('0 Б/с');
    expect(formatUploadSpeed(512 * 1024)).toBe('512 КБ/с');
    expect(formatUploadSpeed(Math.round(18.4 * 1024 * 1024))).toBe('18.4 МБ/с');
  });
});

describe('formatEta', () => {
  it('возвращает null для null, нечисловых и неположительных значений', () => {
    expect(formatEta(null)).toBeNull();
    expect(formatEta(0)).toBeNull();
    expect(formatEta(-12)).toBeNull();
    expect(formatEta(Number.NaN)).toBeNull();
    expect(formatEta(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('форматирует секунды, минуты и часы в читаемый вид на русском', () => {
    expect(formatEta(0.4)).toBe('~1 сек');
    expect(formatEta(15)).toBe('~15 сек');
    expect(formatEta(59)).toBe('~59 сек');
    expect(formatEta(59.4)).toBe('~1 мин');
    expect(formatEta(60)).toBe('~1 мин');
    expect(formatEta(125)).toBe('~2 мин 5 сек');
    expect(formatEta(180)).toBe('~3 мин');
    expect(formatEta(3600)).toBe('~1 ч');
    expect(formatEta(5400)).toBe('~1 ч 30 мин');
    expect(formatEta(7320)).toBe('~2 ч 2 мин');
  });
});
