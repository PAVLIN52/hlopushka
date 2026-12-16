import { createHash, createHmac } from 'node:crypto';

import { ValidationException } from '@/core/exceptions';

import { loadConfig } from '@/config/app.config';

import { TokenCipher } from './token-cipher';

const TEST_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: 'postgresql://hlopushka:hlopushka@localhost:5432/hlopushka',
  JWT_ACCESS_SECRET: 'access-secret-for-cipher-spec-0123456789',
  JWT_REFRESH_SECRET: 'refresh-secret-for-cipher-spec-0123456789',
  APP_ENCRYPTION_KEY: 'cipher-spec-encryption-key-0123456789abcdef',
};

describe('TokenCipher — AAD (v2) и защита OAuth2 state (nonce + replay)', () => {
  const config = loadConfig(TEST_ENV);
  let cipher: TokenCipher;

  beforeEach(() => {
    cipher = new TokenCipher(config);
  });

  describe('AES-256-GCM с AAD (v2) и обратной совместимостью (v1)', () => {
    it('шифрует с AAD в формат v2: и расшифровывает только с совпадающим AAD', () => {
      const secret = '1//0gStudioSecretToken-🎬';
      const aad = 'studio-ai:11111111-1111-4111-8111-111111111111';

      const encrypted = cipher.encrypt(secret, aad);
      expect(encrypted).toMatch(/^v2:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
      expect(cipher.decrypt(encrypted, aad)).toBe(secret);

      // Отсутствующий или пустой AAD для v2 → ValidationException.
      expect(() => cipher.decrypt(encrypted)).toThrow(ValidationException);
      expect(() => cipher.decrypt(encrypted, '')).toThrow(ValidationException);

      // Другой AAD → ValidationException (несовпадение auth tag).
      expect(() => cipher.decrypt(encrypted, 'studio-ai:other-studio')).toThrow(
        ValidationException,
      );

      // Подмена шифротекста v2 → ValidationException.
      const [ver, iv, tag, body] = encrypted.split(':');
      const tampered = `${ver}:${iv}:${tag}:${body!.slice(0, -2)}${body!.endsWith('ff') ? '00' : 'ff'}`;
      expect(() => cipher.decrypt(tampered, aad)).toThrow(ValidationException);
    });

    it('отклоняет пустой AAD при encrypt()', () => {
      expect(() => cipher.encrypt('secret', '')).toThrow(ValidationException);
    });

    it('сохраняет legacy-формат v1 без AAD и расшифровывает v1 даже если передан AAD', () => {
      const legacy = cipher.encrypt('legacy-refresh-token');
      expect(legacy).toMatch(/^v1:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
      expect(cipher.decrypt(legacy)).toBe('legacy-refresh-token');
      expect(cipher.decrypt(legacy, 'studio-ai:any-studio')).toBe('legacy-refresh-token');
    });
  });

  describe('signState / verifyState (jti, expectedNonce, consume)', () => {
    it('автоматически добавляет случайный jti в подписанный state', () => {
      const s1 = cipher.signState({ studioId: 's1', userId: 'u1' });
      const s2 = cipher.signState({ studioId: 's1', userId: 'u1' });

      const p1 = JSON.parse(Buffer.from(s1.split('.')[0]!, 'base64url').toString('utf8')) as {
        jti?: string;
        data: Record<string, string>;
      };
      const p2 = JSON.parse(Buffer.from(s2.split('.')[0]!, 'base64url').toString('utf8')) as {
        jti?: string;
        data: Record<string, string>;
      };

      expect(p1.jti).toMatch(/^[0-9a-f]{32}$/);
      expect(p2.jti).toMatch(/^[0-9a-f]{32}$/);
      expect(p1.jti).not.toBe(p2.jti);
      expect(cipher.verifyState(s1)).toEqual({ studioId: 's1', userId: 'u1' });
    });

    it('проверяет expectedNonce с помощью timingSafeEqual и отклоняет отсутствующий/неверный nonce', () => {
      const nonce = 'csrf-nonce-abcdef0123456789';
      const stateWithNonce = cipher.signState({ studioId: 's1', userId: 'u1', nonce });
      const stateWithoutNonce = cipher.signState({ studioId: 's1', userId: 'u1' });

      expect(cipher.verifyState(stateWithNonce, { expectedNonce: nonce })).toEqual({
        studioId: 's1',
        userId: 'u1',
        nonce,
      });

      expect(() =>
        cipher.verifyState(stateWithNonce, { expectedNonce: 'wrong-nonce-abcdef0123456789' }),
      ).toThrow(ValidationException);
      expect(() => cipher.verifyState(stateWithNonce, { expectedNonce: '' })).toThrow(
        ValidationException,
      );
      expect(() => cipher.verifyState(stateWithoutNonce, { expectedNonce: nonce })).toThrow(
        ValidationException,
      );
    });

    it('блокирует повторное использование state при consume: true (защита от replay)', () => {
      const nonce = 'nonce-replay-check';
      const state = cipher.signState({ studioId: 's1', userId: 'u1', nonce });

      // Ошибка проверки nonce не должна сжигать state до легитимного предъявления.
      expect(() =>
        cipher.verifyState(state, { consume: true, expectedNonce: 'attacker-wrong-nonce' }),
      ).toThrow(ValidationException);

      // Первое легитимное предъявление проходит.
      expect(cipher.verifyState(state, { consume: true, expectedNonce: nonce })).toEqual({
        studioId: 's1',
        userId: 'u1',
        nonce,
      });

      // Повторное предъявление того же state отклоняется.
      expect(() => cipher.verifyState(state, { consume: true, expectedNonce: nonce })).toThrow(
        ValidationException,
      );
    });

    it('блокирует replay и для legacy state без поля jti (по хэшу токена)', () => {
      const key = createHash('sha256').update(config.encryptionKey, 'utf8').digest();
      const legacyPayload = {
        data: { studioId: 's-legacy', userId: 'u-legacy' },
        exp: Date.now() + 60_000,
      };
      const encoded = Buffer.from(JSON.stringify(legacyPayload), 'utf8').toString('base64url');
      const sig = createHmac('sha256', key).update(encoded, 'utf8').digest('base64url');
      const legacyToken = `${encoded}.${sig}`;

      expect(cipher.verifyState(legacyToken, { consume: true })).toEqual({
        studioId: 's-legacy',
        userId: 'u-legacy',
      });
      expect(() => cipher.verifyState(legacyToken, { consume: true })).toThrow(ValidationException);
    });
  });
});
