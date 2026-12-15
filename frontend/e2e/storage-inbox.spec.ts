import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { DEMO_USERS, login, openProjectBoard, PROJECT_TITLES, seedDemoData } from './helpers';

const SCREENSHOT_DIR_003 = path.resolve(__dirname, '../../docs/screenshots/003');

function materialsScreenshot(filename: string): string {
  fs.mkdirSync(SCREENSHOT_DIR_003, { recursive: true });
  return path.join(SCREENSHOT_DIR_003, filename);
}

test.describe('Инкремент 003 — Google Диск, «Пачка» материалов и вложения', () => {
  test.beforeEach(() => {
    seedDemoData();
  });

  test('Сценарий 1–4: Интеграции студии, «Пачка» материалов, загрузка файла, конвертация в задачу и вложения в TaskDialog', async ({
    browser,
  }) => {
    const headContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const headPage = await headContext.newPage();

    // 1. Вкладка «Интеграции» студии (Google Диск / Локальный режим).
    await login(headPage, DEMO_USERS.anya);
    await headPage.getByRole('link', { name: 'Интеграции', exact: true }).click();
    await headPage.waitForURL(/\/studios\/[^/]+\/integrations$/);
    await expect(headPage.getByText('Google Диск').first()).toBeVisible();
    await expect(headPage.getByText('Локальный режим').first()).toBeVisible();
    await headPage.waitForTimeout(250);
    await headPage.screenshot({
      path: materialsScreenshot('01-studio-integrations.png'),
      fullPage: true,
    });

    // 2. Переходим в проект «Клип» → вкладка «Материалы».
    await headPage.getByRole('link', { name: 'Проекты', exact: true }).click();
    await openProjectBoard(headPage, PROJECT_TITLES.clip);
    await headPage.getByRole('link', { name: 'Материалы', exact: true }).click();
    await headPage.waitForURL(/\/projects\/[^/]+\/materials$/);
    await expect(headPage.getByText('Референсы по свету и цвету от режиссёра')).toBeVisible();

    // Добавляем новый материал с файлом и внешней ссылкой.
    await headPage.getByRole('button', { name: 'Добавить материал' }).first().click();
    const createDialog = headPage.getByTestId('create-material-dialog');
    await expect(createDialog).toBeVisible();
    await createDialog.getByTestId('material-title-input').fill('Правки заказчика по монтажу');
    await createDialog
      .getByTestId('material-external-url-input')
      .fill('https://drive.google.com/file/d/client-notes/view');
    await createDialog.getByTestId('material-external-link-name-input').fill('client-notes.pdf');
    await createDialog.getByTestId('material-file-input').setInputFiles({
      name: 'timecodes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('00:12 - cut\n00:45 - logo\n'),
    });
    await createDialog.getByTestId('create-material-submit').click();
    await expect(createDialog).toBeHidden();

    await expect(headPage.getByText('Правки заказчика по монтажу')).toBeVisible();
    await expect(headPage.getByText('timecodes.txt')).toBeVisible();
    await expect(headPage.getByText('client-notes.pdf')).toBeVisible();
    await headPage.waitForTimeout(300);
    await headPage.screenshot({
      path: materialsScreenshot('02-project-materials-inbox.png'),
      fullPage: true,
    });

    // 3. Конвертация материала в задачу в 1 клик (с переносом обоих вложений).
    const newMaterialCard = headPage
      .locator('[data-testid^="material-card-"]')
      .filter({ hasText: 'Правки заказчика по монтажу' });
    await newMaterialCard.getByRole('button', { name: 'В задачу' }).click();
    const convertDialog = headPage.getByTestId('convert-to-task-dialog');
    await expect(convertDialog).toBeVisible();
    await expect(convertDialog.getByTestId('convert-task-attachments-notice')).toContainText('2');
    await convertDialog.getByTestId('convert-to-task-submit').click();
    await expect(convertDialog).toBeHidden();

    // Открываем доску и проверяем перенесённую задачу + её вложения в TaskDialog.
    await headPage.getByRole('link', { name: 'Доска', exact: true }).click();
    await headPage.waitForURL(/\/projects\/[^/]+\/board$/);
    const todoCol = headPage.getByTestId('kanban-column-TODO');
    const createdCard = todoCol.getByText('Правки заказчика по монтажу');
    await expect(createdCard).toBeVisible();
    await createdCard.click();

    const attachmentsSection = headPage.getByTestId('task-attachments-section');
    await expect(attachmentsSection).toBeVisible();
    await expect(attachmentsSection.getByText('timecodes.txt')).toBeVisible();
    await expect(attachmentsSection.getByText('client-notes.pdf')).toBeVisible();
    await headPage.waitForTimeout(300);
    await headPage.screenshot({
      path: materialsScreenshot('03-task-dialog-attachments.png'),
    });

    await headContext.close();

    // 4. Боря (MEMBER): может добавить материал и вложение, но НЕ видит «В задачу» и «Удалить».
    const memberContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const memberPage = await memberContext.newPage();

    await login(memberPage, DEMO_USERS.borya);
    await openProjectBoard(memberPage, PROJECT_TITLES.clip);
    await memberPage.getByRole('link', { name: 'Материалы', exact: true }).click();
    await memberPage.waitForURL(/\/projects\/[^/]+\/materials$/);

    await expect(memberPage.getByRole('button', { name: 'Добавить материал' }).first()).toBeVisible();
    await expect(memberPage.getByRole('button', { name: 'В задачу' })).toHaveCount(0);
    await expect(memberPage.getByRole('button', { name: 'Удалить' })).toHaveCount(0);

    // Боря добавляет внешнюю ссылку в существующую задачу через TaskDialog.
    await memberPage.getByRole('link', { name: 'Доска', exact: true }).click();
    await memberPage.getByText('Правки заказчика по монтажу').click();
    const memberAttachments = memberPage.getByTestId('task-attachments-section');
    await expect(memberAttachments).toBeVisible();
    await memberAttachments.getByTestId('attachment-add-link-toggle').click();
    await memberAttachments.getByTestId('attachment-link-name-input').fill('Черновик Frame.io');
    await memberAttachments
      .getByTestId('attachment-link-url-input')
      .fill('https://frame.io/presentations/borya-cut');
    await memberAttachments.getByTestId('attachment-link-submit').click();
    await expect(memberAttachments.getByText('Черновик Frame.io')).toBeVisible();
    await expect(memberAttachments.locator('[data-testid^="attachment-delete-"]')).toHaveCount(0);

    await memberContext.close();
  });

  test('Сценарий 5: Пакетная resumable-загрузка с прогрессом, баннером «Не закрывайте сайт» и загрузкой папки', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    await login(page, DEMO_USERS.anya);
    await openProjectBoard(page, PROJECT_TITLES.clip);
    await page.getByRole('link', { name: 'Материалы', exact: true }).click();
    await page.waitForURL(/\/projects\/[^/]+\/materials$/);

    // Замедляем dev-upload на 400 мс, чтобы гарантированно проверить прогресс-бар и предупреждение.
    await page.route('**/api/storage/dev-upload/**', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      await route.continue();
    });

    // 1. Пакетная загрузка 2 файлов в новый материал.
    await page.getByRole('button', { name: 'Добавить материал' }).first().click();
    const createDialog = page.getByTestId('create-material-dialog');
    await expect(createDialog).toBeVisible();
    await createDialog.getByTestId('material-title-input').fill('Пакет исходников со смены');
    await createDialog.getByTestId('material-file-input').setInputFiles([
      {
        name: 'cam-a-notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Camera A LUT and exposure notes'),
      },
      {
        name: 'cam-b-notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Camera B sync timecode notes'),
      },
    ]);
    await createDialog.getByTestId('create-material-submit').click();

    await expect(createDialog.getByTestId('upload-do-not-close-warning')).toBeVisible();
    await expect(createDialog.getByTestId('upload-overall-progress')).toBeVisible();
    await expect(createDialog).toBeHidden({ timeout: 15_000 });

    const batchCard = page
      .locator('[data-testid^="material-card-"]')
      .filter({ hasText: 'Пакет исходников со смены' });
    await expect(batchCard).toBeVisible();
    await expect(batchCard.getByText('cam-a-notes.txt')).toBeVisible();
    await expect(batchCard.getByText('cam-b-notes.txt')).toBeVisible();

    // Убираем искусственную задержку перед загрузкой папки.
    await page.unroute('**/api/storage/dev-upload/**');

    // 2. Загрузка целой папки с вложенной структурой в существующий материал.
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hlopushka-folder-e2e-'));
    const shootDir = path.join(tmpRoot, 'День 1 — Съёмка');
    try {
      fs.mkdirSync(path.join(shootDir, 'Камера A'), { recursive: true });
      fs.mkdirSync(path.join(shootDir, 'Звук'), { recursive: true });
      fs.writeFileSync(path.join(shootDir, 'Камера A', 'clip01.txt'), 'clip-01-data');
      fs.writeFileSync(path.join(shootDir, 'Звук', 'audio01.txt'), 'audio-01-data');
      fs.writeFileSync(path.join(shootDir, '.DS_Store'), 'junk');

      await batchCard.getByTestId('upload-folder-input').setInputFiles(shootDir);

      const folderGroup = batchCard.getByTestId('attachment-folder-group');
      await expect(folderGroup).toBeVisible({ timeout: 15_000 });
      await expect(folderGroup).toContainText('День 1 — Съёмка');
      await expect(folderGroup).toContainText('2');

      // Раскрываем папку и проверяем вложенные пути (без .DS_Store).
      await folderGroup.getByRole('button').first().click();
      await expect(folderGroup).toContainText('clip01.txt');
      await expect(folderGroup).toContainText('audio01.txt');
      await expect(folderGroup).not.toContainText('.DS_Store');

      // Удаляем загруженную папку целиком в 1 клик с подтверждением.
      await folderGroup.getByTestId('attachment-folder-delete').click();
      await page.getByTestId('confirm-delete-folder-button').click();
      await expect(folderGroup).toHaveCount(0, { timeout: 10_000 });
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      await context.close();
    }
  });
});
