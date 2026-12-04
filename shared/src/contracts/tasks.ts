import type { Priority, Stage, TaskType } from '../enums';

import type { UserDto } from './auth';

/** Тело запроса на создание задачи в проекте. */
export interface CreateTaskDto {
  title: string;
  type: TaskType;
  stage?: Stage;
  priority?: Priority;
  description?: string;
  assigneeId?: string;
  /** Дата и время срока в формате ISO 8601, например `2026-12-10T18:00:00.000Z`. */
  deadline?: string;
  beforeId?: string;
  afterId?: string;
}

/** Задача в ответах API. */
export interface TaskDto {
  id: string;
  title: string;
  description: string | null;
  type: TaskType;
  stage: Stage;
  priority: Priority;
  rank: string;
  assignee: Pick<UserDto, 'id' | 'name'> | null;
  authorId: string;
  /** Дата и время срока в формате ISO 8601, например `2026-12-10T18:00:00.000Z`, или `null`. */
  deadline: string | null;
  isOverdue: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** Тело запроса на обновление задачи. `null` очищает необязательное значение. */
export interface UpdateTaskDto {
  expectedVersion: number;
  title?: string;
  type?: TaskType;
  priority?: Priority;
  description?: string | null;
  assigneeId?: string | null;
  /** Дата и время срока в формате ISO 8601, например `2026-12-10T18:00:00.000Z`, или `null`. */
  deadline?: string | null;
}

/** Колонка доски с задачами одного этапа. */
export interface BoardColumnDto {
  stage: Stage;
  tasks: TaskDto[];
}

/** Доступность отмены и повтора действий на доске. */
export interface BoardHistoryDto {
  canUndo: boolean;
  canRedo: boolean;
}

/** Доска проекта в ответах API. */
export interface BoardDto {
  columns: BoardColumnDto[];
  overdue: string[];
  history: BoardHistoryDto;
}
