import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { generateKeyBetween } from 'fractional-indexing';

import { Priority, Stage, STAGE_ORDER, TaskType } from '@hlopushka/shared';

import { IRepository } from '@/core/collections';
import {
  ConflictException,
  ErrorCodes,
  NotFoundException,
  ValidationException,
} from '@/core/exceptions';
import { TaskCreatorRegistry } from '@/core/patterns/factory';

import { PrismaService } from '@/infrastructure/prisma/prisma.service';

import { ITaskData, Task } from './entities/task.entity';

interface ITaskPlacement {
  beforeId?: string;
  afterId?: string;
}

export interface IMoveTaskData extends ITaskPlacement {
  projectId: string;
  expectedVersion: number;
  toStage: Stage;
}

export interface IMovedTaskRecord {
  task: Task;
  before: { stage: Stage; rank: string };
  versionBefore: number;
}

export interface IRestoreTaskPlacementData {
  projectId: string;
  expectedVersion: number;
  toStage: Stage;
  rank: string;
}

export interface ICreateTaskData extends ITaskPlacement {
  projectId: string;
  authorId: string;
  title: string;
  type: TaskType;
  stage: Stage;
  priority?: Priority;
  description?: string;
  assigneeId?: string;
  deadline?: Date;
}

export interface IUpdateTaskData {
  projectId: string;
  expectedVersion: number;
  title?: string;
  description?: string | null;
  type?: TaskType;
  priority?: Priority;
  assigneeId?: string | null;
  deadline?: Date | null;
}

const WITH_ASSIGNEE = { assignee: { select: { id: true, name: true } } } as const;
const STAGES: readonly string[] = STAGE_ORDER;
type TaskRow = Prisma.TaskGetPayload<{ include: typeof WITH_ASSIGNEE }>;

// Дробные ключи упорядочены по кодовым единицам, независимо от локали базы.
const compareRank = (a: { id: string; rank: string }, b: { id: string; rank: string }): number => {
  if (a.rank !== b.rank) {
    return a.rank < b.rank ? -1 : 1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

/** Хранит карточки и восстанавливает доменные подклассы через реестр создателей. */
@Injectable()
export class TasksRepository implements IRepository<Task, ICreateTaskData, IUpdateTaskData> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly creators: TaskCreatorRegistry<Task, ITaskData>,
  ) {}

  public async findById(id: string): Promise<Task | null> {
    const row = await this.prisma.task.findUnique({ where: { id }, include: WITH_ASSIGNEE });
    return row ? this.toTask(row) : null;
  }

  /** Ищет задачу только в указанном проекте. */
  public async findInProject(projectId: string, id: string): Promise<Task> {
    const row = await this.prisma.task.findUnique({
      where: { id, projectId },
      include: WITH_ASSIGNEE,
    });
    if (!row) throw this.notFound(id);
    return this.toTask(row);
  }

  /** Загружает задачи проекта в порядке этапов и позиций. */
  public async findByProjectOrdered(projectId: string): Promise<Task[]> {
    const rows = await this.prisma.task.findMany({
      where: { projectId },
      include: WITH_ASSIGNEE,
      orderBy: { id: 'asc' },
    });
    return rows
      .sort((a, b) => STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage) || compareRank(a, b))
      .map((row) => this.toTask(row));
  }

  public async create(data: ICreateTaskData): Promise<Task> {
    const { beforeId, afterId, ...task } = data;
    const row = await this.prisma.$transaction(async (tx) => {
      await this.lockAssignee(tx, task.projectId, task.assigneeId);
      await this.lockProjectPlacement(tx, task.projectId);
      const rank = await this.calculateRank(tx, task.projectId, task.stage, { beforeId, afterId });
      return tx.task.create({ data: { ...task, rank }, include: WITH_ASSIGNEE });
    });
    return this.toTask(row);
  }

  public update(id: string, data: IUpdateTaskData): Promise<Task> {
    return this.updateWithVersion(id, data);
  }

  /** Изменяет задачу проекта и атомарно увеличивает её версию. */
  public async updateWithVersion(id: string, data: IUpdateTaskData): Promise<Task> {
    const { projectId, expectedVersion, ...changes } = data;
    const where = { id, projectId };
    const row = await this.prisma.$transaction(async (tx) => {
      await this.readAtVersion(tx, where, expectedVersion);
      await this.lockAssignee(tx, projectId, changes.assigneeId);
      return this.writeAtVersion(tx, where, expectedVersion, changes);
    });
    return this.toTask(row);
  }

  /** Проверяет переход и сохраняет новую позицию в одной транзакции. */
  public async moveWithVersion(
    id: string,
    data: IMoveTaskData,
    validateTransition: (from: Stage) => void,
  ): Promise<Task> {
    const { task } = await this.moveWithSnapshot(id, data, validateTransition);
    return task;
  }

  /** Проверяет переход, сохраняет новую позицию и возвращает снимок до перемещения. */
  public async moveWithSnapshot(
    id: string,
    data: IMoveTaskData,
    validateTransition: (from: Stage) => void,
  ): Promise<IMovedTaskRecord> {
    const { projectId, expectedVersion, toStage, beforeId, afterId } = data;
    const where = { id, projectId };
    const { row, before, versionBefore } = await this.prisma.$transaction(async (tx) => {
      await this.lockProjectPlacement(tx, projectId);
      const current = await this.readAtVersion(tx, where, expectedVersion);
      validateTransition(current.stage as Stage);
      const rank = await this.calculateRank(tx, projectId, toStage, { beforeId, afterId }, id);
      const updated = await this.writeAtVersion(tx, where, expectedVersion, {
        stage: toStage,
        rank,
      });
      return {
        row: updated,
        before: { stage: current.stage as Stage, rank: current.rank },
        versionBefore: current.version,
      };
    });
    return { task: this.toTask(row), before, versionBefore };
  }

  /** Восстанавливает этап и позицию карточки без повтора при конфликте версий. */
  public async restoreWithVersion(
    id: string,
    data: IRestoreTaskPlacementData,
    validateTransition: (from: Stage) => void,
  ): Promise<Task> {
    const { projectId, expectedVersion, toStage, rank } = data;
    const where = { id, projectId };
    const row = await this.prisma.$transaction(async (tx) => {
      await this.lockProjectPlacement(tx, projectId);
      const current = await this.readAtVersion(tx, where, expectedVersion);
      validateTransition(current.stage as Stage);
      const existing = (
        await tx.task.findMany({
          where: { projectId, stage: toStage, id: { not: id } },
          select: { id: true, rank: true },
          orderBy: { id: 'asc' },
        })
      ).sort(compareRank);
      const safeRank = this.resolveRestoreRank(existing, rank);
      return this.writeAtVersion(tx, where, expectedVersion, { stage: toStage, rank: safeRank });
    });
    return this.toTask(row);
  }

  public delete(id: string): Promise<void> {
    return this.deleteTask(id);
  }

  /** Удаляет карточку только из указанного проекта. */
  public deleteInProject(projectId: string, id: string): Promise<void> {
    return this.deleteTask(id, projectId);
  }

  private async deleteTask(id: string, projectId?: string): Promise<void> {
    const { count } = await this.prisma.task.deleteMany({ where: { id, projectId } });
    if (count === 0) throw this.notFound(id);
  }

  private async lockProjectPlacement(
    tx: Prisma.TransactionClient,
    projectId: string,
  ): Promise<void> {
    const project = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Project" WHERE id = ${projectId}::uuid FOR NO KEY UPDATE
    `;
    if (project.length === 0) {
      throw new NotFoundException('Проект не найден', projectId, ErrorCodes.PROJECT_NOT_FOUND);
    }
  }

  private async readCurrent(
    tx: Prisma.TransactionClient,
    where: { id: string; projectId: string },
  ) {
    const current = await tx.task.findUnique({
      where,
      select: { stage: true, rank: true, version: true },
    });
    if (!current) throw this.notFound(where.id);
    return current;
  }

  private async readAtVersion(
    tx: Prisma.TransactionClient,
    where: { id: string; projectId: string },
    expectedVersion: number,
  ) {
    const current = await this.readCurrent(tx, where);
    if (current.version !== expectedVersion)
      throw this.versionConflict(where.id, expectedVersion, current.version);
    return current;
  }

  private async writeAtVersion(
    tx: Prisma.TransactionClient,
    where: { id: string; projectId: string },
    expectedVersion: number,
    changes: Prisma.TaskUncheckedUpdateManyInput,
  ): Promise<TaskRow> {
    const { count } = await tx.task.updateMany({
      where: { ...where, version: expectedVersion },
      data: { ...changes, version: { increment: 1 } },
    });
    if (count === 0) {
      const current = await this.readCurrent(tx, where);
      throw this.versionConflict(where.id, expectedVersion, current.version);
    }
    return tx.task.findUniqueOrThrow({ where, include: WITH_ASSIGNEE });
  }

  private async lockAssignee(
    tx: Prisma.TransactionClient,
    projectId: string,
    assigneeId?: string | null,
  ): Promise<void> {
    if (!assigneeId) return;

    // Удаление сотрудника блокирует студию, а отключение от проекта удаляет строку участника.
    await tx.$queryRaw`
      SELECT studio.id FROM "Studio" AS studio
      JOIN "Project" AS project ON project."studioId" = studio.id
      WHERE project.id = ${projectId}::uuid FOR KEY SHARE OF studio
    `;
    const members = await tx.$queryRaw<{ userId: string }[]>`
      SELECT "userId" FROM "ProjectMember"
      WHERE "projectId" = ${projectId}::uuid AND "userId" = ${assigneeId}::uuid FOR KEY SHARE
    `;
    if (members.length === 0) {
      throw new ValidationException(
        'Исполнитель не подключён к проекту',
        { assigneeId },
        ErrorCodes.ASSIGNEE_NOT_MEMBER,
      );
    }
  }

  private async calculateRank(
    tx: Prisma.TransactionClient,
    projectId: string,
    stage: Stage,
    { beforeId, afterId }: ITaskPlacement,
    excludeId?: string,
  ): Promise<string> {
    const ranks = (
      await tx.task.findMany({
        where: { projectId, stage, id: excludeId ? { not: excludeId } : undefined },
        select: { id: true, rank: true },
        orderBy: { id: 'asc' },
      })
    ).sort(compareRank);
    const beforeIndex = beforeId
      ? ranks.findIndex(({ id }) => id === beforeId.toLowerCase())
      : ranks.length;
    const afterIndex = afterId ? ranks.findIndex(({ id }) => id === afterId.toLowerCase()) : -1;
    if ((beforeId && beforeIndex < 0) || (afterId && afterIndex < 0) || afterIndex >= beforeIndex) {
      throw new ValidationException(
        'Некорректные соседи в колонке задачи',
        { beforeId, afterId },
        ErrorCodes.TASK_VALIDATION,
      );
    }

    // Если между переданными соседями уже добавили карточки, используем ближайшую границу.
    const index = afterId ? afterIndex + 1 : beforeIndex;
    const prevRank = ranks[index - 1]?.rank ?? null;
    const nextRank = ranks[index]?.rank ?? null;
    if (prevRank !== null && nextRank !== null && prevRank >= nextRank) {
      const strictlyNext = ranks.slice(index).find((item) => item.rank > prevRank)?.rank ?? null;
      return generateKeyBetween(prevRank, strictlyNext);
    }
    return generateKeyBetween(prevRank, nextRank);
  }

  private resolveRestoreRank(
    existing: readonly { id: string; rank: string }[],
    desiredRank: string,
  ): string {
    const collisionIndex = existing.findIndex((item) => item.rank === desiredRank);
    if (collisionIndex < 0) {
      return desiredRank;
    }

    const prevRank = existing[collisionIndex - 1]?.rank ?? null;
    if (prevRank === null || prevRank < desiredRank) {
      return generateKeyBetween(prevRank, desiredRank);
    }

    const strictlyNext =
      existing.slice(collisionIndex + 1).find((item) => item.rank > desiredRank)?.rank ?? null;
    return generateKeyBetween(desiredRank, strictlyNext);
  }

  private notFound(id: string): NotFoundException {
    return new NotFoundException('Задача не найдена', id, ErrorCodes.TASK_NOT_FOUND);
  }

  private versionConflict(id: string, expectedVersion: number, version: number): ConflictException {
    return new ConflictException(
      'Задача уже была изменена',
      { id, expectedVersion, version },
      ErrorCodes.TASK_VERSION_CONFLICT,
    );
  }

  private toTask(row: TaskRow): Task {
    const type = row.type as TaskType;
    return this.creators.get(type).create({
      ...row,
      type,
      stage: row.stage as Stage,
      priority: row.priority as Priority,
    });
  }
}
