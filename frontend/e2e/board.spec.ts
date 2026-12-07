import { expect, test } from '@playwright/test';

import {
  DEMO_PASSWORD,
  DEMO_STUDIO_NAME,
  DEMO_USERS,
  dragTaskToColumn,
  ensureScreenshotDir,
  login,
  MOVE_URL_RE,
  openProjectBoard,
  PROJECT_TITLES,
  REDO_URL_RE,
  screenshotPath,
  seedDemoData,
  UNDO_URL_RE,
} from './helpers';

test.describe.serial('Kanban board E2E (T098)', () => {
  test.beforeAll(() => {
    seedDemoData();
    ensureScreenshotDir();
  });

  test('Scenario 3: studio head sees studio and projects', async ({ page }) => {
    await login(page, DEMO_USERS.anya, DEMO_PASSWORD);

    await expect(page.getByRole('heading', { name: DEMO_STUDIO_NAME })).toBeVisible();
    await expect(
      page
        .locator('a[href^="/projects/"][href$="/board"]')
        .filter({ hasText: PROJECT_TITLES.clip })
        .first(),
    ).toBeVisible();

    await page.screenshot({ path: screenshotPath('03-studio-projects.png') });
  });

  test('Scenario 12: member mode hides create/edit/delete controls (US6)', async ({ page }) => {
    await login(page, DEMO_USERS.borya, DEMO_PASSWORD);
    await openProjectBoard(page, PROJECT_TITLES.clip);

    await expect(page.getByTestId('create-task-button')).toHaveCount(0);
    await expect(page.locator('[data-testid^="create-task-column-"]')).toHaveCount(0);

    const taskCard = page
      .getByTestId('kanban-column-PREPRODUCTION')
      .locator('[data-testid^="task-card-"]')
      .first();
    await expect(taskCard).toBeVisible();
    await taskCard.click();

    const dialog = page.getByTestId('task-dialog-readonly');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Сохранить' })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Удалить' })).toHaveCount(0);

    await page.waitForTimeout(250);
    await page.screenshot({ path: screenshotPath('12-member-mode.png') });

    await dialog.getByRole('button', { name: 'Закрыть' }).click();
    await expect(dialog).toBeHidden();
  });

  test('Scenario 7: two-context realtime sync completes under 2 s (US4/SC-007)', async ({
    browser,
  }) => {
    const anyaContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const boryaContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });

    try {
      const anyaPage = await anyaContext.newPage();
      const boryaPage = await boryaContext.newPage();

      await login(anyaPage, DEMO_USERS.anya, DEMO_PASSWORD);
      await openProjectBoard(anyaPage, PROJECT_TITLES.clip);

      await login(boryaPage, DEMO_USERS.borya, DEMO_PASSWORD);
      await openProjectBoard(boryaPage, PROJECT_TITLES.clip);

      // Allow Socket.IO `board:join` acknowledgements to settle on both clients.
      await anyaPage.waitForTimeout(600);

      const boryaTaskCard = boryaPage
        .getByTestId('kanban-column-PREPRODUCTION')
        .locator('[data-testid^="task-card-"]')
        .filter({ hasText: 'Найти локацию для съёмки' })
        .first();
      await expect(boryaTaskCard).toBeVisible();

      const taskTestId = await boryaTaskCard.getAttribute('data-testid');
      expect(taskTestId).toBeTruthy();
      if (!taskTestId) {
        throw new Error('Missing data-testid on target task card');
      }

      await expect(
        anyaPage.getByTestId('kanban-column-PREPRODUCTION').getByTestId(taskTestId),
      ).toBeVisible();

      const moveResponsePromise = boryaPage.waitForResponse(
        (response) => response.request().method() === 'POST' && MOVE_URL_RE.test(response.url()),
      );

      await dragTaskToColumn(boryaPage, boryaTaskCard, 'kanban-column-EDITING');

      const moveResponse = await moveResponsePromise;
      expect(moveResponse.status()).toBe(200);
      const confirmedAt = performance.now();

      await expect(
        anyaPage.getByTestId('kanban-column-EDITING').getByTestId(taskTestId),
      ).toBeVisible({ timeout: 2000 });
      const syncElapsedMs = performance.now() - confirmedAt;

      expect(syncElapsedMs).toBeLessThan(2000);
      await expect(
        anyaPage.getByTestId('kanban-column-PREPRODUCTION').getByTestId(taskTestId),
      ).toHaveCount(0);

      await anyaPage.screenshot({ path: screenshotPath('07-realtime-sync.png') });
    } finally {
      await anyaContext.close();
      await boryaContext.close();
    }
  });

  test('Scenario 8: forbidden transition rolls back and shows allowed stages toast (FR-017/SC-005)', async ({
    page,
  }) => {
    await login(page, DEMO_USERS.borya, DEMO_PASSWORD);
    await openProjectBoard(page, PROJECT_TITLES.clip);

    const editingColumn = page.getByTestId('kanban-column-EDITING');
    const deliveryColumn = page.getByTestId('kanban-column-DELIVERY');

    const taskCard = editingColumn
      .locator('[data-testid^="task-card-"]')
      .filter({ hasText: 'Найти локацию для съёмки' })
      .first();
    await expect(taskCard).toBeVisible();

    const taskTestId = await taskCard.getAttribute('data-testid');
    expect(taskTestId).toBeTruthy();
    if (!taskTestId) {
      throw new Error('Missing data-testid on task card in EDITING');
    }

    const moveResponsePromise = page.waitForResponse(
      (response) => response.request().method() === 'POST' && MOVE_URL_RE.test(response.url()),
    );

    await dragTaskToColumn(page, taskCard, 'kanban-column-DELIVERY');

    const moveResponse = await moveResponsePromise;
    expect(moveResponse.status()).toBe(400);

    await expect(editingColumn.getByTestId(taskTestId)).toBeVisible();
    await expect(deliveryColumn.getByTestId(taskTestId)).toHaveCount(0);

    const toast = page.getByText(/Переход недоступен.*Допустимые этапы/);
    await expect(toast).toBeVisible();

    await page.waitForTimeout(400);
    await page.screenshot({ path: screenshotPath('08-forbidden-transition.png') });
  });

  test('Scenario 10: 3 moves -> 3 undos -> 2 redos restore expected stages (US5/SC-006)', async ({
    page,
  }) => {
    await login(page, DEMO_USERS.borya, DEMO_PASSWORD);
    await openProjectBoard(page, PROJECT_TITLES.clip);

    const initialCard = page
      .getByTestId('kanban-column-PREPRODUCTION')
      .locator('[data-testid^="task-card-"]')
      .filter({ hasText: 'Составить график съёмочных дней' })
      .first();
    await expect(initialCard).toBeVisible();

    const taskTestId = await initialCard.getAttribute('data-testid');
    expect(taskTestId).toBeTruthy();
    if (!taskTestId) {
      throw new Error('Missing data-testid on task card for undo/redo');
    }

    const moveTargets = ['SHOOTING', 'EDITING', 'COLOR'] as const;
    let currentStage = 'PREPRODUCTION';

    for (const targetStage of moveTargets) {
      const card = page.getByTestId(`kanban-column-${currentStage}`).getByTestId(taskTestId);
      const moveResponsePromise = page.waitForResponse(
        (response) => response.request().method() === 'POST' && MOVE_URL_RE.test(response.url()),
      );

      await dragTaskToColumn(page, card, `kanban-column-${targetStage}`);

      const moveResponse = await moveResponsePromise;
      expect(moveResponse.status()).toBe(200);
      await moveResponse.finished();
      await expect(
        page.getByTestId(`kanban-column-${targetStage}`).getByTestId(taskTestId),
      ).toBeVisible();
      // Let React Query onSuccess commit the updated task version before the next drag.
      await page.waitForTimeout(50);
      currentStage = targetStage;
    }

    const undoStages = ['EDITING', 'SHOOTING', 'PREPRODUCTION'] as const;
    for (const expectedStage of undoStages) {
      const undoButton = page.getByTestId('board-undo-button');
      await expect(undoButton).toBeEnabled();

      const undoResponsePromise = page.waitForResponse(
        (response) => response.request().method() === 'POST' && UNDO_URL_RE.test(response.url()),
      );
      await undoButton.click();

      const undoResponse = await undoResponsePromise;
      expect(undoResponse.status()).toBe(200);
      await undoResponse.finished();
      await expect(
        page.getByTestId(`kanban-column-${expectedStage}`).getByTestId(taskTestId),
      ).toBeVisible();
    }

    await expect(
      page.getByTestId('kanban-column-PREPRODUCTION').getByTestId(taskTestId),
    ).toBeVisible();

    const redoStages = ['SHOOTING', 'EDITING'] as const;
    for (const expectedStage of redoStages) {
      const redoButton = page.getByTestId('board-redo-button');
      await expect(redoButton).toBeEnabled();

      const redoResponsePromise = page.waitForResponse(
        (response) => response.request().method() === 'POST' && REDO_URL_RE.test(response.url()),
      );
      await redoButton.click();

      const redoResponse = await redoResponsePromise;
      expect(redoResponse.status()).toBe(200);
      await redoResponse.finished();
      await expect(
        page.getByTestId(`kanban-column-${expectedStage}`).getByTestId(taskTestId),
      ).toBeVisible();
    }

    await expect(
      page.getByTestId('kanban-column-EDITING').getByTestId(taskTestId),
    ).toBeVisible();

    await page.screenshot({ path: screenshotPath('10-undo-redo.png') });
  });
});
