import { hkdfSync } from 'node:crypto';

import { ValidationException } from '@/core/exceptions';

import { loadConfig } from './app.config';

const BASE_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: 'postgresql://hlopushka:hlopushka@localhost:5432/hlopushka',
  JWT_ACCESS_SECRET: 'access-secret-for-config-unit-tests-0123456789',
  JWT_REFRESH_SECRET: 'refresh-secret-for-config-unit-tests-0123456789',
};

describe('loadConfig (разделение секретов и конфигурация Telegram)', () => {
  it('деривирует encryptionKey через HKDF в non-production вместо повторного использования JWT_ACCESS_SECRET', () => {
    const config = loadConfig(BASE_ENV);
    const expectedDerived = Buffer.from(
      hkdfSync(
        'sha256',
        BASE_ENV.JWT_ACCESS_SECRET!,
        'hlopushka-encryption-key-v1',
        'token-cipher',
        32,
      ),
    ).toString('hex');

    expect(config.encryptionKey).toBe(expectedDerived);
    expect(config.encryptionKey).not.toBe(config.jwtAccessSecret);
    expect(config.encryptionKey).toHaveLength(64);
  });

  it('требует явный APP_ENCRYPTION_KEY в production и отклоняет слишком короткий ключ', () => {
    expect(() => loadConfig({ ...BASE_ENV, NODE_ENV: 'production' })).toThrow(ValidationException);
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        NODE_ENV: 'production',
        APP_ENCRYPTION_KEY: 'too-short-key',
      }),
    ).toThrow(ValidationException);

    const prodKey = 'production-encryption-key-0123456789abcdef';
    const config = loadConfig({
      ...BASE_ENV,
      NODE_ENV: 'production',
      APP_ENCRYPTION_KEY: `  ${prodKey}  `,
    });
    expect(config.isProduction).toBe(true);
    expect(config.encryptionKey).toBe(prodKey);
  });

  it('не подставляет encryptionKey или jwtAccessSecret в telegram.webhookSecret', () => {
    const config = loadConfig({
      ...BASE_ENV,
      TELEGRAM_BOT_TOKEN: '123456:TEST_BOT_TOKEN',
    });

    expect(config.telegram).not.toBeNull();
    expect(config.telegram?.webhookSecret).toBeNull();
    expect(config.telegram?.localDataDir).toBeNull();
  });

  it('проверяет длину TELEGRAM_WEBHOOK_SECRET в production и разбирает TELEGRAM_LOCAL_DATA_DIR', () => {
    const prodEnv: NodeJS.ProcessEnv = {
      ...BASE_ENV,
      NODE_ENV: 'production',
      APP_ENCRYPTION_KEY: 'production-encryption-key-0123456789abcdef',
      TELEGRAM_BOT_TOKEN: '123456:TEST_BOT_TOKEN',
    };

    expect(() =>
      loadConfig({ ...prodEnv, TELEGRAM_WEBHOOK_SECRET: 'too-short' }),
    ).toThrow(ValidationException);

    const config = loadConfig({
      ...prodEnv,
      TELEGRAM_WEBHOOK_SECRET: 'valid-telegram-webhook-secret-1234',
      TELEGRAM_LOCAL_DATA_DIR: ' /var/lib/telegram-bot-api ',
    });

    expect(config.telegram?.webhookSecret).toBe('valid-telegram-webhook-secret-1234');
    expect(config.telegram?.localDataDir).toBe('/var/lib/telegram-bot-api');
  });
});
