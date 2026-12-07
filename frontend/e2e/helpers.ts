import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { expect, type Locator, type Page } from '@playwright/test';

/** Пароль демо-пользователей из `backend/prisma/seed.ts`. */
export const DEMO_PASSWORD = 'Klapper2026';

/** Учётные записи демо-пользователей из `backend/prisma/seed.ts`. */
export const DEMO_USERS = {
  anya: 'anya@hlopushka.test',
  borya: 'borya@hlopushka.test',
  vika: 'vika@hlopushka.test',
} as const;

export const DEMO_STUDIO_NAME = 'Кадр';

export const PROJECT_TITLES = {
  clip: 'Клип',
  big: 'Нагрузочный проект (200 задач)',
} as const;

export const MOVE_URL_RE = /\/api\/projects\/[^/]+\/tasks\/[^/]+\/move$/;
export const UNDO_URL_RE = /\/api\/projects\/[^/]+\/board\/undo$/;
export const REDO_URL_RE = /\/api\/projects\/[^/]+\/board\/redo$/;

const REPO_ROOT = path.resolve(__dirname, '../..');

/** Каталог для скриншотов отчёта по спецификации 001. */
export const SCREENSHOT_DIR = path.resolve(__dirname, '../../docs/screenshots/001');

/** Создаёт каталог для скриншотов, если он ещё не существует. */
export function ensureScreenshotDir(): void {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

/** Возвращает путь к файлу скриншота, предварительно создавая каталог. */
export function screenshotPath(filename: string): string {
  ensureScreenshotDir();
  return path.join(SCREENSHOT_DIR, filename);
}

/** Пересоздаёт демо-данные (включая нагрузочный проект на 200 задач) в исходном состоянии. */
export function seedDemoData(): void {
  execSync('npm run seed -w backend -- --big', {
    cwd: REPO_ROOT,
    stdio: 'pipe',
  });
}

/** Выполняет вход через форму `/login` и переходит в демо-студию «Кадр». */
export async function login(
  page: Page,
  email: string,
  password: string = DEMO_PASSWORD,
): Promise<void> {
  await page.goto('/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await page.waitForURL(/\/studios\/[^/]+\/projects$/);

  const heading = page.locator('main h1').first();
  await expect(heading).toBeVisible();
  if ((await heading.textContent())?.trim() !== DEMO_STUDIO_NAME) {
    const apiBase = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api';
    const studiosRes = await page.request.get(`${apiBase}/studios`);
    expect(studiosRes.ok()).toBe(true);
    const studios = (await studiosRes.json()) as Array<{ id: string; name: string }>;
    const demoStudio = studios.find((studio) => studio.name === DEMO_STUDIO_NAME);
    if (!demoStudio) {
      throw new Error(`Demo studio "${DEMO_STUDIO_NAME}" not found for ${email}`);
    }
    await page.goto(`/studios/${demoStudio.id}/projects`);
    await expect(page.getByRole('heading', { name: DEMO_STUDIO_NAME })).toBeVisible();
  }
}

/** Открывает канбан-доску проекта по его названию со страницы проектов студии. */
export async function openProjectBoard(page: Page, projectTitle: string): Promise<void> {
  const projectLink = page
    .locator('a[href^="/projects/"][href$="/board"]')
    .filter({ hasText: projectTitle })
    .first();
  await expect(projectLink).toBeVisible();
  await projectLink.click();
  await page.waitForURL(/\/projects\/[^/]+\/board$/);
  await expect(page.getByTestId('kanban-column-PREPRODUCTION')).toBeVisible();
}

/**
 * Перетаскивает карточку задачи в указанную колонку с учётом `PointerSensor`
 * (`activationConstraint: { distance: 6 }`) из `@dnd-kit/core`.
 */
export async function dragTaskToColumn(
  page: Page,
  taskLocator: Locator,
  targetColumnTestId: string,
): Promise<void> {
  const targetColumn = page.getByTestId(targetColumnTestId);
  const dropZone = targetColumn.locator(':scope > div').first();

  await expect(taskLocator).toBeVisible();
  await expect(dropZone).toBeVisible();

  await targetColumn.scrollIntoViewIfNeeded();
  await taskLocator.scrollIntoViewIfNeeded();

  const viewport = page.viewportSize() ?? { width: 1440, height: 900 };
  let srcBox = await taskLocator.boundingBox();
  let dstBox = await dropZone.boundingBox();

  if (dstBox && (dstBox.x < 0 || dstBox.x + dstBox.width > viewport.width)) {
    await targetColumn.scrollIntoViewIfNeeded();
    srcBox = await taskLocator.boundingBox();
    dstBox = await dropZone.boundingBox();
  }

  if (!srcBox) {
    throw new Error('Could not determine bounding box of dragged task card');
  }
  if (!dstBox) {
    throw new Error(`Could not determine bounding box of target column ${targetColumnTestId}`);
  }

  const srcCenterX = srcBox.x + srcBox.width / 2;
  const srcCenterY = srcBox.y + srcBox.height / 2;
  const activateX = srcCenterX + 12 < viewport.width ? srcCenterX + 12 : srcCenterX - 12;
  const dstCenterX = Math.max(8, Math.min(dstBox.x + dstBox.width / 2, viewport.width - 8));
  const dstCenterY = Math.max(
    8,
    Math.min(dstBox.y + Math.min(dstBox.height / 2, 120), viewport.height - 24),
  );

  await page.mouse.move(srcCenterX, srcCenterY);
  await page.mouse.down();
  await page.mouse.move(activateX, srcCenterY + 2, { steps: 4 });
  await page.mouse.move(dstCenterX, dstCenterY, { steps: 14 });
  await page.waitForTimeout(120);
  await page.mouse.up();
}
