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
const CIPHER_VERSION_V1 = 'v1';
const CIPHER_VERSION_V2 = 'v2';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const STATE_JTI_BYTES = 16;
const DEFAULT_STATE_TTL_SECONDS = 600;
const MAX_CONSUMED_STATES = 5_000;
const HEX_PATTERN = /^[0-9a-f]+$/i;

/** Внутренняя структура подписанного OAuth2 `state`. */
export interface IOAuthStatePayload {
  readonly data: Record<string, string>;
  readonly exp: number;
  readonly nonce?: string;
  readonly jti?: string;
}

/** Дополнительные параметры проверки OAuth2 `state` (защита от CSRF и replay). */
export interface IVerifyStateOptions {
  /** Пометить `jti` (или хэш токена) как использованный, отклоняя повторное предъявление. */
  readonly consume?: boolean;
  /** Ожидаемый nonce (например, из HttpOnly cookie), сверяемый через `timingSafeEqual`. */
  readonly expectedNonce?: string;
}

/**
 * Криптографический сервис для хранения OAuth-токенов и защиты OAuth2 `state`.
 *
 * - Шифрует секреты алгоритмом `AES-256-GCM` со случайным 12-байтным IV:
 *   - без AAD — формат `v1:<iv>:<tag>:<ciphertext>` (обратная совместимость);
 *   - с AAD — формат `v2:<iv>:<tag>:<ciphertext>` с привязкой контекста (`setAAD`).
 * - Подписывает OAuth2 `state` с помощью `HMAC-SHA256`, случайным `jti`, опциональным `nonce`
 *   и проверкой срока действия `exp` для защиты от CSRF и replay-атак.
 */
@Injectable()
export class TokenCipher {
  private readonly key: Buffer;
  private readonly consumedStates = new Map<string, number>();

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.key = createHash('sha256').update(config.encryptionKey, 'utf8').digest();
  }

  /**
   * Шифрует строку с помощью AES-256-GCM.
   * При передаче `aad` привязывает контекст через `setAAD` и возвращает формат `v2:<iv>:<tag>:<ciphertext>`.
   * Без `aad` сохраняет legacy-формат `v1:<iv>:<tag>:<ciphertext>`.
   */
  public encrypt(plainText: string, aad?: string): string {
    if (aad !== undefined && aad.length === 0) {
      throw new ValidationException(
        'Контекст шифрования (AAD) не может быть пустым',
        null,
        ErrorCodes.VALIDATION,
      );
    }

    const iv = randomBytes(IV_LENGTH_BYTES);
    const cipher = createCipheriv(CIPHER_ALGORITHM, this.key, iv);
    const version = aad !== undefined ? CIPHER_VERSION_V2 : CIPHER_VERSION_V1;
    if (aad !== undefined) {
      cipher.setAAD(Buffer.from(aad, 'utf8'));
    }

    const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();

    return `${version}:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  /**
   * Расшифровывает строку формата `v1:...` (legacy без AAD) или `v2:...` (с обязательным `aad`)
   * и проверяет auth tag.
   * Для `v2:` при отсутствии `aad` или несовпадении тега/контекста выбрасывает `ValidationException`.
   */
  public decrypt(payload: string, aad?: string): string {
    const parts = payload.split(':');
    const version = parts[0];
    if (
      parts.length !== 4 ||
      (version !== CIPHER_VERSION_V1 && version !== CIPHER_VERSION_V2)
    ) {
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

    if (version === CIPHER_VERSION_V2 && (!aad || aad.length === 0)) {
      throw new ValidationException(
        'Отсутствует контекст (AAD) для расшифровки токена',
        null,
        ErrorCodes.VALIDATION,
      );
    }

    try {
      const iv = Buffer.from(ivHex, 'hex');
      const tag = Buffer.from(tagHex, 'hex');
      const encrypted = Buffer.from(encryptedHex, 'hex');

      const decipher = createDecipheriv(CIPHER_ALGORITHM, this.key, iv);
      if (version === CIPHER_VERSION_V2 && aad !== undefined) {
        decipher.setAAD(Buffer.from(aad, 'utf8'));
      }
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
      return decrypted.toString('utf8');
    } catch {
      if (version === CIPHER_VERSION_V2) {
        throw new ValidationException(
          'Не удалось расшифровать токен хранилища: несовпадение контекста или auth tag',
          null,
          ErrorCodes.VALIDATION,
        );
      }
      throw new CustomException(
        'Не удалось расшифровать токен хранилища',
        null,
        ErrorCodes.STORAGE_PROVIDER_ERROR,
      );
    }
  }

  /**
   * Подписывает произвольные строковые данные для параметра Google OAuth2 `state`
   * с помощью HMAC-SHA256, уникального `jti` и временем истечения `exp`.
   */
  public signState(
    data: Record<string, string>,
    ttlSeconds = DEFAULT_STATE_TTL_SECONDS,
  ): string {
    const jti =
      typeof data.jti === 'string' && data.jti.length > 0
        ? data.jti
        : randomBytes(STATE_JTI_BYTES).toString('hex');
    const nonce =
      typeof data.nonce === 'string' && data.nonce.length > 0 ? data.nonce : undefined;

    const payload: IOAuthStatePayload = {
      data: { ...data },
      exp: Date.now() + ttlSeconds * 1000,
      jti,
      ...(nonce !== undefined ? { nonce } : {}),
    };
    const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signature = this.computeHmac(encodedPayload);
    return `${encodedPayload}.${signature}`;
  }

  /**
   * Проверяет HMAC-SHA256 подпись, срок действия `state`, опционально сверяет `nonce`
   * и блокирует повторное использование (`consume: true`).
   * При подделке, истечении срока, несовпадении nonce или replay выбрасывает `ValidationException`.
   */
  public verifyState(token: string, options?: IVerifyStateOptions): Record<string, string> {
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

    const now = Date.now();
    if (now > parsed.exp) {
      throw new ValidationException(
        'Срок действия OAuth-состояния истёк',
        null,
        ErrorCodes.VALIDATION,
      );
    }

    if (options?.expectedNonce !== undefined) {
      const stateNonce = parsed.nonce ?? parsed.data.nonce;
      if (!options.expectedNonce || !stateNonce) {
        throw new ValidationException(
          'Отсутствует nonce OAuth-состояния',
          null,
          ErrorCodes.VALIDATION,
        );
      }
      const receivedNonceBuf = Buffer.from(stateNonce, 'utf8');
      const expectedNonceBuf = Buffer.from(options.expectedNonce, 'utf8');
      if (
        receivedNonceBuf.length !== expectedNonceBuf.length ||
        !timingSafeEqual(receivedNonceBuf, expectedNonceBuf)
      ) {
        throw new ValidationException(
          'Несовпадение nonce OAuth-состояния',
          null,
          ErrorCodes.VALIDATION,
        );
      }
    }

    if (options?.consume === true) {
      this.sweepConsumedStates(now);
      const stateKey =
        parsed.jti ?? createHash('sha256').update(token, 'utf8').digest('hex');
      if (this.consumedStates.has(stateKey)) {
        throw new ValidationException(
          'OAuth-состояние уже было использовано',
          null,
          ErrorCodes.VALIDATION,
        );
      }
      while (this.consumedStates.size >= MAX_CONSUMED_STATES) {
        const oldestKey = this.consumedStates.keys().next().value;
        if (oldestKey === undefined) {
          break;
        }
        this.consumedStates.delete(oldestKey);
      }
      this.consumedStates.set(stateKey, parsed.exp);
    }

    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed.data)) {
      result[key] = value;
    }
    return result;
  }

  private sweepConsumedStates(now: number): void {
    for (const [key, expiresAt] of this.consumedStates) {
      if (expiresAt <= now) {
        this.consumedStates.delete(key);
      }
    }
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
    if (candidate.jti !== undefined && (typeof candidate.jti !== 'string' || candidate.jti.length === 0)) {
      return false;
    }
    if (candidate.nonce !== undefined && typeof candidate.nonce !== 'string') {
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
