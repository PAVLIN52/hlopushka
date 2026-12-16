import { ErrorCodes, ValidationException } from '@/core/exceptions';

/** Настройки SMTP-сервера для отправки календарных приглашений. */
export interface ISmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

/** Настройки OAuth2 для подключения Google Диска студии. */
export interface IGoogleDriveConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/** Настройки Telegram-бота (облачный Bot API или Local Bot API Server). */
export interface ITelegramConfig {
  botToken: string;
  botUsername: string | null;
  webhookSecret: string;
  apiBaseUrl: string;
  pollingEnabled: boolean;
}

/** Настройки Gemini API (включая проксируемый `baseUrl` для обхода геоблока). */
export interface IGeminiConfig {
  apiKey: string;
  model: string;
  baseUrl: string;
}

/** Проверенная конфигурация приложения. */
export interface AppConfig {
  port: number;
  databaseUrl: string;
  jwtAccessSecret: string;
  jwtRefreshSecret: string;
  encryptionKey: string;
  frontendOrigin: string;
  publicApiUrl: string;
  storageMaxUploadBytes: number;
  storageMaxResumableUploadBytes: number;
  googleDrive: IGoogleDriveConfig | null;
  telegram: ITelegramConfig | null;
  gemini: IGeminiConfig | null;
  /** Базовый URL Gemini API (используется и для BYOK-ключей студий, например через прокси из РБ). */
  geminiBaseUrl: string;
  /** Разрешить ли студиям без собственного ключа использовать серверный `GEMINI_API_KEY`. */
  geminiAllowServerFallback: boolean;
  smtp: ISmtpConfig | null;
  isProduction: boolean;
}

const MIN_SECRET_LENGTH = 32;
const DEFAULT_PORT = 4000;
const DEFAULT_SMTP_PORT = 587;
const DEFAULT_SMTP_FROM = 'Хлопушка <noreply@hlopushka.local>';
const DEFAULT_STORAGE_MAX_UPLOAD_MB = 50;
const DEFAULT_STORAGE_MAX_RESUMABLE_UPLOAD_MB = 10240;
const DEFAULT_TELEGRAM_API_BASE_URL = 'https://api.telegram.org';
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com';
const BYTES_PER_MIB = 1024 * 1024;

/** Разбирает необязательную конфигурацию Google Drive OAuth2; при неполных данных возвращает `null`. */
function parseGoogleDriveConfig(
  env: NodeJS.ProcessEnv,
  publicApiUrl: string,
): IGoogleDriveConfig | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;

  const rawRedirectUri = env.GOOGLE_REDIRECT_URI?.trim();
  const redirectUri =
    rawRedirectUri && rawRedirectUri.length > 0
      ? rawRedirectUri
      : `${publicApiUrl}/storage/google/callback`;

  return { clientId, clientSecret, redirectUri };
}

/** Разбирает ограничение размера загружаемого файла в байтах. */
function parseStorageMaxUploadBytes(env: NodeJS.ProcessEnv): number {
  const rawMaxUploadMb = env.STORAGE_MAX_UPLOAD_MB?.trim();
  const maxUploadMb = rawMaxUploadMb ? Number(rawMaxUploadMb) : DEFAULT_STORAGE_MAX_UPLOAD_MB;
  if (!Number.isFinite(maxUploadMb)) {
    throw new ValidationException(
      'STORAGE_MAX_UPLOAD_MB должен быть конечным числом',
      'STORAGE_MAX_UPLOAD_MB',
      ErrorCodes.VALIDATION,
    );
  }
  return Math.max(1, maxUploadMb) * BYTES_PER_MIB;
}

/** Разбирает ограничение размера файла для прямой resumable-загрузки в байтах (по умолчанию 10 ГБ). */
function parseStorageMaxResumableUploadBytes(env: NodeJS.ProcessEnv): number {
  const rawMaxMb = env.STORAGE_MAX_RESUMABLE_UPLOAD_MB?.trim();
  const maxMb = rawMaxMb ? Number(rawMaxMb) : DEFAULT_STORAGE_MAX_RESUMABLE_UPLOAD_MB;
  if (!Number.isFinite(maxMb)) {
    throw new ValidationException(
      'STORAGE_MAX_RESUMABLE_UPLOAD_MB должен быть конечным числом',
      'STORAGE_MAX_RESUMABLE_UPLOAD_MB',
      ErrorCodes.VALIDATION,
    );
  }
  return Math.max(1, maxMb) * BYTES_PER_MIB;
}

/** Разбирает необязательную конфигурацию Telegram-бота; при пустом токене возвращает `null`. */
function parseTelegramConfig(env: NodeJS.ProcessEnv, fallbackSecret: string): ITelegramConfig | null {
  const botToken = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!botToken) return null;

  const rawUsername = env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, '') ?? '';
  const webhookSecret = env.TELEGRAM_WEBHOOK_SECRET?.trim() || fallbackSecret;
  const apiBaseUrl = (env.TELEGRAM_API_BASE_URL?.trim() || DEFAULT_TELEGRAM_API_BASE_URL).replace(
    /\/+$/,
    '',
  );
  const pollingEnabled = env.TELEGRAM_POLLING_ENABLED === 'true';

  return {
    botToken,
    botUsername: rawUsername.length > 0 ? rawUsername : null,
    webhookSecret,
    apiBaseUrl,
    pollingEnabled,
  };
}

/** Разбирает необязательную конфигурацию Gemini API; при пустом ключе возвращает `null`. */
function parseGeminiConfig(env: NodeJS.ProcessEnv): IGeminiConfig | null {
  const apiKey = env.GEMINI_API_KEY?.trim() || env.GEMINI_API_AI_STUDIO?.trim();
  if (!apiKey) return null;

  const model = env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const baseUrl = (env.GEMINI_BASE_URL?.trim() || DEFAULT_GEMINI_BASE_URL).replace(/\/+$/, '');
  return { apiKey, model, baseUrl };
}

/** Разбирает необязательную конфигурацию SMTP; при пустом `SMTP_HOST` возвращает `null`. */
function parseSmtpConfig(env: NodeJS.ProcessEnv): ISmtpConfig | null {
  const host = env.SMTP_HOST?.trim();
  if (!host) return null;

  const rawPort = env.SMTP_PORT?.trim();
  const port = rawPort ? Number(rawPort) : DEFAULT_SMTP_PORT;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new ValidationException(
      'SMTP_PORT должен быть целым числом от 1 до 65535',
      'SMTP_PORT',
      ErrorCodes.VALIDATION,
    );
  }

  const user = env.SMTP_USER?.trim() || undefined;
  const pass = env.SMTP_PASS && env.SMTP_PASS.length > 0 ? env.SMTP_PASS : undefined;
  const from = env.SMTP_FROM?.trim() || DEFAULT_SMTP_FROM;

  return {
    host,
    port,
    secure: env.SMTP_SECURE === 'true',
    ...(user !== undefined ? { user } : {}),
    ...(pass !== undefined ? { pass } : {}),
    from,
  };
}

/**
 * Читает и проверяет переменные окружения. Без обязательных значений
 * приложение не стартует — ошибка видна сразу, а не при первом запросе.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) {
      throw new ValidationException(
        `Не задана переменная окружения ${name}`,
        name,
        ErrorCodes.VALIDATION,
      );
    }
    return value;
  };
  const secret = (name: string): string => {
    const value = required(name);
    if (value.length < MIN_SECRET_LENGTH) {
      throw new ValidationException(
        `${name} должен быть не короче ${MIN_SECRET_LENGTH} символов`,
        name,
        ErrorCodes.VALIDATION,
      );
    }
    return value;
  };

  const jwtAccessSecret = secret('JWT_ACCESS_SECRET');
  const rawEncryptionKey = env.APP_ENCRYPTION_KEY?.trim();
  if (rawEncryptionKey && rawEncryptionKey.length < MIN_SECRET_LENGTH) {
    throw new ValidationException(
      `APP_ENCRYPTION_KEY должен быть не короче ${MIN_SECRET_LENGTH} символов`,
      'APP_ENCRYPTION_KEY',
      ErrorCodes.VALIDATION,
    );
  }
  const encryptionKey = rawEncryptionKey || jwtAccessSecret;

  const port = Number(env.PORT ?? DEFAULT_PORT);
  const rawPublicApiUrl = env.APP_PUBLIC_API_URL?.trim();
  const publicApiUrl = (
    rawPublicApiUrl && rawPublicApiUrl.length > 0 ? rawPublicApiUrl : `http://localhost:${port}/api`
  ).replace(/\/+$/, '');

  return {
    port,
    databaseUrl: required('DATABASE_URL'),
    jwtAccessSecret,
    jwtRefreshSecret: secret('JWT_REFRESH_SECRET'),
    encryptionKey,
    frontendOrigin: env.FRONTEND_ORIGIN ?? 'http://localhost:3000',
    publicApiUrl,
    storageMaxUploadBytes: parseStorageMaxUploadBytes(env),
    storageMaxResumableUploadBytes: parseStorageMaxResumableUploadBytes(env),
    googleDrive: parseGoogleDriveConfig(env, publicApiUrl),
    telegram: parseTelegramConfig(env, encryptionKey),
    gemini: parseGeminiConfig(env),
    geminiBaseUrl: (env.GEMINI_BASE_URL?.trim() || DEFAULT_GEMINI_BASE_URL).replace(/\/+$/, ''),
    geminiAllowServerFallback: env.GEMINI_ALLOW_SERVER_FALLBACK === 'true',
    smtp: parseSmtpConfig(env),
    isProduction: env.NODE_ENV === 'production',
  };
}

/** Токен для внедрения конфигурации через DI NestJS. */
export const APP_CONFIG = Symbol('APP_CONFIG');
