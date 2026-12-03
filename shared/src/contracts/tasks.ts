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
  deadline?: string | null;
}

/** Доска проекта в ответах API. */
export interface BoardDto {
  columns: { stage: Stage; tasks: TaskDto[] }[];
  overdue: string[];
  history: { canUndo: boolean; canRedo: boolean };
}
