import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import { CustomException, ErrorCodes, ValidationException } from '@/core/exceptions';

import { APP_CONFIG, AppConfig } from '@/config/app.config';

const CIPHER_ALGORITHM = 'aes-256-gcm';
const CIPHER_VERSION = 'v1';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const DEFAULT_STATE_TTL_SECONDS = 600;
const HEX_PATTERN = /^[0-9a-f]+$/i;

interface IOAuthStatePayload {
  readonly data: Record<string, string>;
  readonly exp: number;
}

/**
 * Криптографический сервис для хранения OAuth-токенов и защиты OAuth2 `state`.
 *
 * - Шифрует секреты алгоритмом `AES-256-GCM` со случайным 12-байтным IV (`v1:<iv>:<tag>:<ciphertext>`).
 * - Подписывает OAuth2 `state` с помощью `HMAC-SHA256` и проверяет срок действия `exp` для защиты от CSRF.
 */
@Injectable()
export class TokenCipher {
  private readonly key: Buffer;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.key = createHash('sha256').update(config.encryptionKey, 'utf8').digest();
  }

  /** Шифрует строку с помощью AES-256-GCM в версионированный формат `v1:<iv>:<tag>:<ciphertext>`. */
  public encrypt(plainText: string): string {
    const iv = randomBytes(IV_LENGTH_BYTES);
    const cipher = createCipheriv(CIPHER_ALGORITHM, this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();

    return `${CIPHER_VERSION}:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  /**
   * Расшифровывает строку формата `v1:<iv>:<tag>:<ciphertext>` и проверяет auth tag.
   * При повреждении, неверном формате или несовпадении ключа выбрасывает `CustomException`.
   */
  public decrypt(payload: string): string {
    const parts = payload.split(':');
    if (parts.length !== 4 || parts[0] !== CIPHER_VERSION) {
      throw new CustomException(
        'Повреждён формат зашифрованного токена хранилища',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    const [, ivHex, tagHex, encryptedHex] = parts;
    if (
      !ivHex ||
      !tagHex ||
      encryptedHex === undefined ||
      ivHex.length !== IV_LENGTH_BYTES * 2 ||
      tagHex.length !== AUTH_TAG_LENGTH_BYTES * 2 ||
      encryptedHex.length % 2 !== 0 ||
      !HEX_PATTERN.test(ivHex) ||
      !HEX_PATTERN.test(tagHex) ||
      (encryptedHex.length > 0 && !HEX_PATTERN.test(encryptedHex))
    ) {
      throw new CustomException(
        'Повреждён формат зашифрованного токена хранилища',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }

    try {
      const iv = Buffer.from(ivHex, 'hex');
      const tag = Buffer.from(tagHex, 'hex');
      const encrypted = Buffer.from(encryptedHex, 'hex');

      const decipher = createDecipheriv(CIPHER_ALGORITHM, this.key, iv);
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
      return decrypted.toString('utf8');
    } catch {
      throw new CustomException(
        'Не удалось расшифровать токен хранилища',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }
  }

  /**
   * Подписывает произвольные строковые данные для параметра Google OAuth2 `state`
   * с помощью HMAC-SHA256 и временем истечения `exp`.
   */
  public signState(
    data: Record<string, string>,
    ttlSeconds = DEFAULT_STATE_TTL_SECONDS,
  ): string {
    const payload: IOAuthStatePayload = {
      data: { ...data },
      exp: Date.now() + ttlSeconds * 1000,
    };
    const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signature = this.computeHmac(encodedPayload);
    return `${encodedPayload}.${signature}`;
  }

  /**
   * Проверяет HMAC-SHA256 подпись и срок действия `state`.
   * При подделке или истечении срока выбрасывает `ValidationException` (наследник `CustomException`).
   */
  public verifyState(token: string): Record<string, string> {
    const dotIndex = token.indexOf('.');
    if (dotIndex <= 0 || dotIndex !== token.lastIndexOf('.') || dotIndex === token.length - 1) {
      throw new ValidationException(
        'Некорректный формат OAuth-состояния',
        null,
        ErrorCodes.VALIDATION,
      );
    }

    const encodedPayload = token.slice(0, dotIndex);
    const receivedSignature = token.slice(dotIndex + 1);
    const expectedSignature = this.computeHmac(encodedPayload);

    const receivedBuf = Buffer.from(receivedSignature, 'utf8');
    const expectedBuf = Buffer.from(expectedSignature, 'utf8');
    if (receivedBuf.length !== expectedBuf.length || !timingSafeEqual(receivedBuf, expectedBuf)) {
      throw new ValidationException(
        'Некорректная подпись OAuth-состояния',
        null,
        ErrorCodes.VALIDATION,
      );
    }

    let parsed: unknown;
    try {
      const json = Buffer.from(encodedPayload, 'base64url').toString('utf8');
      parsed = JSON.parse(json) as unknown;
    } catch {
      throw new ValidationException(
        'Не удалось разобрать OAuth-состояние',
        null,
        ErrorCodes.VALIDATION,
      );
    }

    if (!this.isValidStatePayload(parsed)) {
      throw new ValidationException(
        'Повреждена структура OAuth-состояния',
        null,
        ErrorCodes.VALIDATION,
      );
    }

    if (Date.now() > parsed.exp) {
      throw new ValidationException(
        'Срок действия OAuth-состояния истёк',
        null,
        ErrorCodes.VALIDATION,
      );
    }

    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed.data)) {
      result[key] = value;
    }
    return result;
  }

  private computeHmac(encodedPayload: string): string {
    return createHmac('sha256', this.key).update(encodedPayload, 'utf8').digest('base64url');
  }

  private isValidStatePayload(value: unknown): value is IOAuthStatePayload {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return false;
    }
    const candidate = value as Record<string, unknown>;
    if (typeof candidate.exp !== 'number' || !Number.isFinite(candidate.exp)) {
      return false;
    }
    if (
      typeof candidate.data !== 'object' ||
      candidate.data === null ||
      Array.isArray(candidate.data)
    ) {
      return false;
    }
    return Object.values(candidate.data as Record<string, unknown>).every(
      (entry) => typeof entry === 'string',
    );
  }
}
