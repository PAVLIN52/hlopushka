import { Injectable } from '@nestjs/common';
import { StudioStorageConnection as StudioStorageConnectionRow } from '@prisma/client';

import { StorageProvider, StudioRole } from '@hlopushka/shared';

import { PrismaService } from '@/infrastructure/prisma/prisma.service';

/** Запись о подключении облачного хранилища студии в БД. */
export interface StudioStorageConnectionRecord {
  id: string;
  studioId: string;
  provider: StorageProvider;
  encryptedRefreshToken: string | null;
  accountEmail: string | null;
  rootFolderId: string | null;
  rootFolderName: string | null;
  connectedById: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Данные для создания или обновления подключения облачного хранилища студии. */
export interface UpsertStudioStorageConnectionData {
  studioId: string;
  provider: StorageProvider;
  encryptedRefreshToken: string | null;
  accountEmail: string | null;
  rootFolderId: string | null;
  rootFolderName: string | null;
  connectedById: string;
}

/** Доступ к подключениям облачного хранилища студий и проверке прав на локальные dev-файлы. */
@Injectable()
export class StorageRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Возвращает запись о подключении хранилища для студии или `null`. */
  public async findByStudioId(studioId: string): Promise<StudioStorageConnectionRecord | null> {
    const row = await this.prisma.studioStorageConnection.findUnique({
      where: { studioId },
    });
    return row ? this.toRecord(row) : null;
  }

  /** Создаёт или перезаписывает подключение облачного хранилища студии. */
  public async upsertConnection(
    data: UpsertStudioStorageConnectionData,
  ): Promise<StudioStorageConnectionRecord> {
    const row = await this.prisma.studioStorageConnection.upsert({
      where: { studioId: data.studioId },
      create: {
        studioId: data.studioId,
        provider: data.provider,
        encryptedRefreshToken: data.encryptedRefreshToken,
        accountEmail: data.accountEmail,
        rootFolderId: data.rootFolderId,
        rootFolderName: data.rootFolderName,
        connectedById: data.connectedById,
      },
      update: {
        provider: data.provider,
        encryptedRefreshToken: data.encryptedRefreshToken,
        accountEmail: data.accountEmail,
        rootFolderId: data.rootFolderId,
        rootFolderName: data.rootFolderName,
        connectedById: data.connectedById,
      },
    });
    return this.toRecord(row);
  }

  /**
   * Атомарно проверяет в транзакции, что `connectedById` всё ещё является `HEAD` студии,
   * и только тогда создаёт/перезаписывает подключение хранилища (защита от TOCTOU).
   * Возвращает `null`, если пользователь больше не руководитель студии.
   */
  public async upsertConnectionIfHead(
    data: UpsertStudioStorageConnectionData,
  ): Promise<StudioStorageConnectionRecord | null> {
    return this.prisma.$transaction(async (tx) => {
      const membership = await tx.studioMember.findUnique({
        where: {
          studioId_userId: {
            studioId: data.studioId,
            userId: data.connectedById,
          },
        },
        select: { role: true },
      });

      if (!membership || membership.role !== StudioRole.HEAD) {
        return null;
      }

      const row = await tx.studioStorageConnection.upsert({
        where: { studioId: data.studioId },
        create: {
          studioId: data.studioId,
          provider: data.provider,
          encryptedRefreshToken: data.encryptedRefreshToken,
          accountEmail: data.accountEmail,
          rootFolderId: data.rootFolderId,
          rootFolderName: data.rootFolderName,
          connectedById: data.connectedById,
        },
        update: {
          provider: data.provider,
          encryptedRefreshToken: data.encryptedRefreshToken,
          accountEmail: data.accountEmail,
          rootFolderId: data.rootFolderId,
          rootFolderName: data.rootFolderName,
          connectedById: data.connectedById,
        },
      });
      return this.toRecord(row);
    });
  }

  /** Удаляет подключение облачного хранилища студии; возвращает `true`, если запись существовала. */
  public async deleteByStudioId(studioId: string): Promise<boolean> {
    const result = await this.prisma.studioStorageConnection.deleteMany({
      where: { studioId },
    });
    return result.count > 0;
  }

  /**
   * Проверяет, имеет ли пользователь доступ к локальному dev-файлу по `providerFileId`:
   * пользователь должен быть участником проекта вложения или `HEAD` студии этого проекта.
   */
  public async findDevFileAccess(providerFileId: string, userId: string): Promise<boolean> {
    const attachment = await this.prisma.attachment.findFirst({
      where: {
        providerFileId,
        provider: StorageProvider.LOCAL_DEV,
        project: {
          OR: [
            { members: { some: { userId } } },
            { studio: { members: { some: { userId, role: StudioRole.HEAD } } } },
          ],
        },
      },
      select: { id: true },
    });
    return attachment !== null;
  }

  private toRecord(row: StudioStorageConnectionRow): StudioStorageConnectionRecord {
    return {
      id: row.id,
      studioId: row.studioId,
      provider: row.provider as StorageProvider,
      encryptedRefreshToken: row.encryptedRefreshToken,
      accountEmail: row.accountEmail,
      rootFolderId: row.rootFolderId,
      rootFolderName: row.rootFolderName,
      connectedById: row.connectedById,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
