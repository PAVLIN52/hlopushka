import type {
  BoardDto,
  BoardHistoryDto,
  CreateTaskDto,
  Stage,
  TaskDto,
  UpdateTaskDto,
} from '@hlopushka/shared';

import { api } from '@/lib/api-client';

/** Предупреждения при сохранении задачи, не блокирующие операцию. */
export type TaskWarning = 'DEADLINE_AFTER_PROJECT_DUE';

/** Ответ API при создании или обновлении задачи. */
export interface TaskWriteResponse {
  task: TaskDto;
  warnings: TaskWarning[];
}

/** Тело запроса на перемещение задачи между этапами или внутри колонки. */
export interface MoveTaskDto {
  expectedVersion: number;
  toStage: Stage;
  beforeId?: string;
  afterId?: string;
}

/** Ответ API при перемещении задачи. */
export interface TaskMoveResponse {
  task: TaskDto;
  history: BoardHistoryDto;
}

/** Запросы канбан-доски и задач проекта (contracts/rest-api.md → Board, Tasks). */
export const boardApi = {
  getBoard: (projectId: string) => api.get<BoardDto>(`/projects/${projectId}/board`),
  createTask: (projectId: string, dto: CreateTaskDto) =>
    api.post<TaskWriteResponse>(`/projects/${projectId}/tasks`, dto),
  updateTask: (projectId: string, taskId: string, dto: UpdateTaskDto) =>
    api.patch<TaskWriteResponse>(`/projects/${projectId}/tasks/${taskId}`, dto),
  deleteTask: (projectId: string, taskId: string) =>
    api.delete<void>(`/projects/${projectId}/tasks/${taskId}`),
  moveTask: (projectId: string, taskId: string, dto: MoveTaskDto) =>
    api.post<TaskMoveResponse>(`/projects/${projectId}/tasks/${taskId}/move`, dto),
  undoBoard: (projectId: string) => api.post<TaskMoveResponse>(`/projects/${projectId}/board/undo`),
  redoBoard: (projectId: string) => api.post<TaskMoveResponse>(`/projects/${projectId}/board/redo`),
};
