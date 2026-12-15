import type { InboxSource, InboxStatus, Priority, TaskType } from '../enums';

import type { AttachmentDto } from './storage';
import type { TaskDto } from './tasks';

/** Элемент «Пачки» материалов проекта. */
export interface InboxItemDto {
  id: string;
  studioId: string;
  projectId: string | null;
  source: InboxSource;
  title: string;
  summary: string | null;
  rawText: string | null;
  sender: string | null;
  status: InboxStatus;
  taskId: string | null;
  createdBy: { id: string; name: string } | null;
  attachments: AttachmentDto[];
  createdAt: string;
  updatedAt: string;
}

/** Тело запроса на добавление материала вручную в «Пачку» проекта. */
export interface CreateInboxItemDto {
  title: string;
  summary?: string;
  rawText?: string;
  sender?: string;
  externalUrl?: string;
  externalLinkName?: string;
}

/** Тело запроса на обновление материала в «Пачке». */
export interface UpdateInboxItemDto {
  title?: string;
  summary?: string | null;
  rawText?: string | null;
  status?: InboxStatus;
}

/** Тело запроса на конвертацию материала в задачу на канбан-доске. */
export interface ConvertInboxItemToTaskDto {
  title?: string;
  description?: string;
  type?: TaskType;
  priority?: Priority;
  assigneeId?: string;
  deadline?: string;
}

/** Результат конвертации материала в задачу. */
export interface ConvertInboxItemResultDto {
  item: InboxItemDto;
  task: TaskDto;
}
