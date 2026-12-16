import { Injectable } from '@nestjs/common';
import { StudioAiConnection as StudioAiConnectionRow } from '@prisma/client';

import { PrismaService } from '@/infrastructure/prisma/prisma.service';

/** Запись о подключении собственного Gemini API-ключа студии (BYOK) в БД. */
export interface StudioAiConnectionRecord {
  id: string;
  studioId: string;
  provider: string;
  encryptedApiKey: string;
  keyHint: string;
  model: string;
  connectedById: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Данные для создания или обновления подключения ИИ-ключа студии. */
export interface UpsertStudioAiConnectionData {
  studioId: string;
  encryptedApiKey: string;
  keyHint: string;
  model: string;
  connectedById: string;
}

/** Доступ к таблице `StudioAiConnection` (BYOK Gemini API-ключи студий). */
@Injectable()
export class AiRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Возвращает запись о подключённом Gemini API-ключе студии или `null`. */
  public async findByStudioId(studioId: string): Promise<StudioAiConnectionRecord | null> {
    const row = await this.prisma.studioAiConnection.findUnique({
      where: { studioId },
    });
    return row ? this.toRecord(row) : null;
  }

  /** Создаёт или перезаписывает зашифрованный Gemini API-ключ и модель студии. */
  public async upsert(data: UpsertStudioAiConnectionData): Promise<StudioAiConnectionRecord> {
    const row = await this.prisma.studioAiConnection.upsert({
      where: { studioId: data.studioId },
      create: {
        studioId: data.studioId,
        provider: 'gemini',
        encryptedApiKey: data.encryptedApiKey,
        keyHint: data.keyHint,
        model: data.model,
        connectedById: data.connectedById,
      },
      update: {
        provider: 'gemini',
        encryptedApiKey: data.encryptedApiKey,
        keyHint: data.keyHint,
        model: data.model,
        connectedById: data.connectedById,
      },
    });
    return this.toRecord(row);
  }

  /** Идемпотентно удаляет подключение ИИ-ключа студии. */
  public async deleteByStudioId(studioId: string): Promise<void> {
    await this.prisma.studioAiConnection.deleteMany({
      where: { studioId },
    });
  }

  private toRecord(row: StudioAiConnectionRow): StudioAiConnectionRecord {
    return {
      id: row.id,
      studioId: row.studioId,
      provider: row.provider,
      encryptedApiKey: row.encryptedApiKey,
      keyHint: row.keyHint,
      model: row.model,
      connectedById: row.connectedById,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
