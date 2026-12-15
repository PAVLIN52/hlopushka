import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { DEMO_USERS, login, seedDemoData } from './helpers';

const SCREENSHOT_DIR_004 = path.resolve(__dirname, '../../docs/screenshots/004');
const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api';

function telegramScreenshot(filename: string): string {
  fs.mkdirSync(SCREENSHOT_DIR_004, { recursive: true });
  return path.join(SCREENSHOT_DIR_004, filename);
}

test.describe('Инкремент 004 — Telegram-бот (/add) и ИИ-анализ (Gemini)', () => {
  test.beforeEach(() => {
    seedDemoData();
  });

  test('Привязка личного Telegram и группового чата студии, права MEMBER и отвязка', async ({
    browser,
  }) => {
    const webhookSecret =
      process.env.TELEGRAM_WEBHOOK_SECRET ||
      process.env.APP_ENCRYPTION_KEY ||
      process.env.JWT_ACCESS_SECRET ||
      'dev-encryption-key-change-me-0123456789abcdef';

    const headContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const headPage = await headContext.newPage();

    await login(headPage, DEMO_USERS.anya);
    await headPage.getByRole('link', { name: 'Интеграции', exact: true }).click();
    await headPage.waitForURL(/\/studios\/[^/]+\/integrations$/);

    const userCard = headPage.getByTestId('telegram-user-card');
    const studioCard = headPage.getByTestId('telegram-studio-card');
    const geminiCard = headPage.getByTestId('gemini-ai-card');

    await expect(userCard).toBeVisible();
    await expect(studioCard).toBeVisible();
    await expect(geminiCard).toBeVisible();

    // 1. Аня генерирует одноразовый код личной привязки и подтверждает его через webhook.
    await userCard.getByTestId('telegram-user-link-button').click();
    const userCommand = (
      await userCard.getByTestId('telegram-user-link-command').textContent()
    )?.trim();
    expect(userCommand).toMatch(/^\/start [A-F0-9]+$/);

    const startRes = await headPage.request.post(`${API_BASE}/telegram/webhook`, {
      headers: { 'x-telegram-bot-api-secret-token': webhookSecret },
      data: {
        update_id: 9001,
        message: {
          message_id: 101,
          from: { id: 88001, first_name: 'Аня', username: 'anya_pw' },
          chat: { id: 88001, type: 'private' },
          text: userCommand,
        },
      },
    });
    expect(startRes.status()).toBe(200);

    await headPage.reload();
    await expect(userCard).toContainText('@anya_pw');
    await expect(userCard.getByTestId('telegram-notifications-toggle')).toBeVisible();

    // 2. Аня генерирует код для группы и привязывает рабочий чат через webhook.
    await studioCard.getByTestId('telegram-studio-link-button').click();
    const groupCommand = (
      await studioCard.getByTestId('telegram-studio-link-command').textContent()
    )?.trim();
    expect(groupCommand).toMatch(/^\/link [A-F0-9]+$/);

    const linkRes = await headPage.request.post(`${API_BASE}/telegram/webhook`, {
      headers: { 'x-telegram-bot-api-secret-token': webhookSecret },
      data: {
        update_id: 9002,
        message: {
          message_id: 102,
          from: { id: 88001, first_name: 'Аня', username: 'anya_pw' },
          chat: { id: -100991122, type: 'supergroup', title: 'Dreamovie Рабочий Чат' },
          text: groupCommand,
        },
      },
    });
    expect(linkRes.status()).toBe(200);

    await headPage.reload();
    await expect(studioCard.getByTestId('telegram-studio-chats')).toContainText(
      'Dreamovie Рабочий Чат',
    );
    await headPage.waitForTimeout(250);
    await headPage.screenshot({
      path: telegramScreenshot('01-telegram-gemini-integrations.png'),
      fullPage: true,
    });

    // 3. Отвязка группы и личного Telegram через UI.
    await studioCard.locator('[data-testid^="telegram-unlink-chat-"]').first().click();
    await expect(studioCard.getByTestId('telegram-studio-chats')).not.toContainText(
      'Dreamovie Рабочий Чат',
    );

    await userCard.getByTestId('telegram-user-unlink-button').click();
    await expect(userCard.getByTestId('telegram-user-link-button')).toBeVisible();

    await headContext.close();

    // 4. Боря (MEMBER): видит личную привязку и статус Gemini, но НЕ видит генератор кода группы.
    const memberContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const memberPage = await memberContext.newPage();

    await login(memberPage, DEMO_USERS.borya);
    await memberPage.getByRole('link', { name: 'Интеграции', exact: true }).click();
    await memberPage.waitForURL(/\/studios\/[^/]+\/integrations$/);

    await expect(memberPage.getByTestId('telegram-user-link-button')).toBeVisible();
    await expect(memberPage.getByTestId('gemini-ai-card')).toBeVisible();
    await expect(memberPage.getByTestId('telegram-studio-link-button')).toHaveCount(0);

    await memberContext.close();
  });
});
