import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { DEMO_USERS, login, openProjectBoard, PROJECT_TITLES, seedDemoData } from './helpers';

const SCREENSHOT_DIR_002 = path.resolve(__dirname, '../../docs/screenshots/002');

function calendarScreenshot(filename: string): string {
  fs.mkdirSync(SCREENSHOT_DIR_002, { recursive: true });
  return path.join(SCREENSHOT_DIR_002, filename);
}

test.describe('Инкремент 002 — Календарь смен, RSVP и webcal://', () => {
  test.beforeEach(() => {
    seedDemoData();
  });

  test('Сценарий 1–2: HEAD создаёт смену в календаре проекта, MEMBER отвечает RSVP и скачивает .ics', async ({
    browser,
  }) => {
    const headContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const headPage = await headContext.newPage();

    await login(headPage, DEMO_USERS.anya);
    await openProjectBoard(headPage, PROJECT_TITLES.clip);

    // Переход на вкладку «Календарь» проекта.
    await headPage.getByRole('link', { name: 'Календарь', exact: true }).click();
    await headPage.waitForURL(/\/projects\/[^/]+\/calendar$/);
    await expect(headPage.getByText('Скаут локации и замер света').first()).toBeVisible();

    // Создаём новую смену от имени руководителя.
    await headPage.getByRole('button', { name: 'Новая смена' }).first().click();
    await expect(headPage.getByRole('dialog')).toBeVisible();
    await headPage
      .getByPlaceholder('Например, Съёмочная смена — павильон 2')
      .fill('Ночная смена в павильоне');
    await headPage
      .getByPlaceholder('Например, ул. Правды, 24, студия А')
      .fill('Павильон №3');

    // Отмечаем участников (Аня и Боря).
    const dialog = headPage.getByRole('dialog');
    await dialog.getByLabel(/Аня/i).check();
    await dialog.getByLabel(/Боря/i).check();
    await dialog.getByRole('button', { name: 'Создать смену' }).click();
    await expect(dialog).toBeHidden();

    await expect(headPage.getByText('Ночная смена в павильоне').first()).toBeVisible();
    await headPage.waitForTimeout(300);
    await headPage.screenshot({
      path: calendarScreenshot('01-project-calendar.png'),
      fullPage: true,
    });

    // Проверяем переключение видов Неделя и Список.
    await headPage.getByRole('button', { name: 'Неделя', exact: true }).click();
    await expect(headPage.getByText('Ночная смена в павильоне').first()).toBeVisible();
    await headPage.getByRole('button', { name: 'Список', exact: true }).click();
    await expect(headPage.getByText('Ночная смена в павильоне').first()).toBeVisible();

    await headContext.close();

    // Входим как Боря (MEMBER): не видит кнопку создания, подтверждает RSVP и скачивает .ics.
    const memberContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const memberPage = await memberContext.newPage();

    await login(memberPage, DEMO_USERS.borya);
    await openProjectBoard(memberPage, PROJECT_TITLES.clip);
    await memberPage.getByRole('link', { name: 'Календарь', exact: true }).click();
    await memberPage.waitForURL(/\/projects\/[^/]+\/calendar$/);

    await expect(memberPage.getByRole('button', { name: 'Новая смена' })).toHaveCount(0);
    await memberPage.getByText('Ночная смена в павильоне').first().click();

    const memberDialog = memberPage.getByRole('dialog');
    await expect(memberDialog).toBeVisible();
    await expect(memberDialog.getByRole('button', { name: 'Удалить' })).toHaveCount(0);

    // RSVP «Пойду».
    await memberDialog.getByRole('button', { name: 'Пойду' }).click();
    await expect(memberDialog.getByText('Пойду').first()).toBeVisible();

    // Проверка ссылки «Скачать .ics».
    const downloadLink = memberDialog.getByRole('link', { name: /Скачать \.ics/i });
    await expect(downloadLink).toBeVisible();
    const icsHref = await downloadLink.getAttribute('href');
    expect(icsHref).toBeTruthy();
    const icsRes = await memberPage.request.get(icsHref!);
    expect(icsRes.status()).toBe(200);
    const icsText = await icsRes.text();
    expect(icsText).toContain('BEGIN:VCALENDAR');
    expect(icsText).toContain('METHOD:REQUEST');
    expect(icsText).toContain('Ночная смена в павильоне');

    await memberPage.waitForTimeout(300);
    await memberPage.screenshot({
      path: calendarScreenshot('02-member-rsvp-dialog.png'),
      fullPage: true,
    });

    await memberContext.close();
  });

  test('Сценарий 3–4: сводный календарь студии, изоляция Вики, webcal://-фид и ротация токена', async ({
    browser,
  }) => {
    const boryaContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const boryaPage = await boryaContext.newPage();

    await login(boryaPage, DEMO_USERS.borya);
    await boryaPage.getByRole('link', { name: 'Календарь', exact: true }).click();
    await boryaPage.waitForURL(/\/studios\/[^/]+\/calendar$/);

    await expect(boryaPage.getByText('Скаут локации и замер света').first()).toBeVisible();
    await boryaPage.getByRole('button', { name: 'Неделя', exact: true }).click();
    await boryaPage.waitForTimeout(300);
    await boryaPage.screenshot({
      path: calendarScreenshot('03-studio-calendar-week.png'),
      fullPage: true,
    });

    // Открываем модалку «Подключить календарь».
    await boryaPage.getByRole('button', { name: /Подключить календарь/i }).click();
    const subDialog = boryaPage.getByRole('dialog');
    await expect(subDialog).toBeVisible();

    const appleLink = subDialog.getByRole('link', { name: /Apple Calendar/i });
    await expect(appleLink).toBeVisible();
    const webcalHref = await appleLink.getAttribute('href');
    expect(webcalHref).toMatch(/^webcal:\/\//);

    const urlInput = subDialog.locator('input[readonly]').first();
    const feedUrl = await urlInput.inputValue();
    expect(feedUrl).toMatch(/\/api\/calendar\/[0-9a-f]{64}\.ics$/);

    await boryaPage.waitForTimeout(300);
    await boryaPage.screenshot({
      path: calendarScreenshot('04-subscribe-modal.png'),
      fullPage: true,
    });

    // Проверяем публичный .ics-фид Бори: только его привязанные смены и его дедлайны.
    const feedRes = await boryaPage.request.get(feedUrl);
    expect(feedRes.status()).toBe(200);
    const feedText = await feedRes.text();
    expect(feedText).toContain('BEGIN:VCALENDAR');
    expect(feedText).toContain('Скаут локации и замер света');
    expect(feedText).toContain('Основная съёмочная смена');
    // «Продюсерский созвон с лейблом» назначен только на Аню — его быть НЕ должно!
    expect(feedText).not.toContain('Продюсерский созвон с лейблом');

    // Перевыпускаем ссылку: старая должна вернуть 404, новая — 200.
    await subDialog.getByRole('button', { name: 'Перевыпустить ссылку' }).click();
    await subDialog.getByRole('button', { name: 'Подтвердить перевыпуск' }).click();

    await expect
      .poll(async () => urlInput.inputValue(), { timeout: 5000 })
      .not.toBe(feedUrl);
    const rotatedUrl = await urlInput.inputValue();
    expect(rotatedUrl).toMatch(/\/api\/calendar\/[0-9a-f]{64}\.ics$/);

    const oldRes = await boryaPage.request.get(feedUrl);
    expect(oldRes.status()).toBe(404);
    const newRes = await boryaPage.request.get(rotatedUrl);
    expect(newRes.status()).toBe(200);

    await boryaContext.close();

    // Вика (не подключена к «Клипу») не видит смены «Клипа» в сводном календаре студии.
    const vikaContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const vikaPage = await vikaContext.newPage();

    await login(vikaPage, DEMO_USERS.vika);
    await vikaPage.getByRole('link', { name: 'Календарь', exact: true }).click();
    await vikaPage.waitForURL(/\/studios\/[^/]+\/calendar$/);
    await expect(vikaPage.getByText('Скаут локации и замер света')).toHaveCount(0);
    await expect(vikaPage.getByText('Основная съёмочная смена')).toHaveCount(0);

    await vikaContext.close();
  });
});
