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

/** Проверенная конфигурация приложения. */
export interface AppConfig {
  port: number;
  databaseUrl: string;
  jwtAccessSecret: string;
  jwtRefreshSecret: string;
  frontendOrigin: string;
  publicApiUrl: string;
  smtp: ISmtpConfig | null;
  isProduction: boolean;
}

const MIN_SECRET_LENGTH = 32;
const DEFAULT_PORT = 4000;
const DEFAULT_SMTP_PORT = 587;
const DEFAULT_SMTP_FROM = 'Хлопушка <noreply@hlopushka.local>';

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

  const port = Number(env.PORT ?? DEFAULT_PORT);
  const rawPublicApiUrl = env.APP_PUBLIC_API_URL?.trim();
  const publicApiUrl = (
    rawPublicApiUrl && rawPublicApiUrl.length > 0 ? rawPublicApiUrl : `http://localhost:${port}/api`
  ).replace(/\/+$/, '');

  return {
    port,
    databaseUrl: required('DATABASE_URL'),
    jwtAccessSecret: secret('JWT_ACCESS_SECRET'),
    jwtRefreshSecret: secret('JWT_REFRESH_SECRET'),
    frontendOrigin: env.FRONTEND_ORIGIN ?? 'http://localhost:3000',
    publicApiUrl,
    smtp: parseSmtpConfig(env),
    isProduction: env.NODE_ENV === 'production',
  };
}

/** Токен для внедрения конфигурации через DI NestJS. */
export const APP_CONFIG = Symbol('APP_CONFIG');
