'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import {
  Stage,
  type BoardColumnDto,
  type BoardDto,
  type BoardEvent,
  type ProjectMemberDto,
  type TaskDto,
} from '@hlopushka/shared';

import { SESSION_KEY, useSession } from '@/features/auth/use-session';
import { projectMembersKey } from '@/features/projects/use-project-members';
import { projectKey } from '@/features/projects/use-projects';
import { STUDIOS_KEY } from '@/features/studios/use-studios';
import { refreshSession } from '@/lib/api-client';
import { createBoardSocket } from '@/lib/socket-client';

import { boardKey } from './use-board';

/** Полезная нагрузка события переноса карточки `task.moved`. */
export interface TaskMovedPayload {
  taskId: string;
  stage: Stage;
  rank: string;
  version: number;
}

/** Полезная нагрузка события удаления карточки `task.deleted`. */
export interface TaskDeletedPayload {
  taskId: string;
}

/** Полезная нагрузка события исключения участника `member.removed`. */
export interface MemberRemovedPayload {
  userId: string;
}

/** Полезная нагрузка события изменения прав `access.changed`. */
export interface AccessChangedPayload {
  userId: string;
}

/** Ответ сервера на событие входа в комнату доски `board:join`. */
interface BoardJoinAck {
  ok: boolean;
  code?: string;
}

/** Состояние realtime-подключения к канбан-доске проекта. */
export interface UseBoardSocketResult {
  isOffline: boolean;
  accessRevoked: boolean;
  accessRevokedMessage: string | null;
}

/** Сравнивает задачи по `rank` в лексикографическом ASCII-порядке (без `localeCompare`). */
export function compareTaskRank(a: TaskDto, b: TaskDto): number {
  return a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0;
}

function findTask(board: BoardDto, taskId: string): TaskDto | undefined {
  for (const column of board.columns) {
    const found = column.tasks.find((task) => task.id === taskId);
    if (found) return found;
  }
  return undefined;
}

function computeOverdue(columns: BoardColumnDto[]): string[] {
  return columns
    .flatMap((column) => column.tasks)
    .filter(
      (task): task is TaskDto & { deadline: string } =>
        task.isOverdue && task.stage !== Stage.DELIVERY && task.deadline !== null,
    )
    .sort((a, b) => {
      const diff = new Date(a.deadline).getTime() - new Date(b.deadline).getTime();
      if (diff !== 0) return diff;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .map((task) => task.id);
}

function upsertTask(
  board: BoardDto,
  incoming: TaskDto,
): { board: BoardDto; needsRefetch: boolean } {
  const existing = findTask(board, incoming.id);
  if (existing && existing.version >= incoming.version) {
    return { board, needsRefetch: false };
  }

  let inserted = false;
  const columns: BoardColumnDto[] = board.columns.map((column) => {
    const withoutTask = column.tasks.filter((task) => task.id !== incoming.id);
    if (column.stage === incoming.stage) {
      inserted = true;
      return {
        ...column,
        tasks: [...withoutTask, incoming].sort(compareTaskRank),
      };
    }
    return withoutTask.length === column.tasks.length
      ? column
      : { ...column, tasks: withoutTask };
  });

  if (!inserted) {
    columns.push({ stage: incoming.stage, tasks: [incoming] });
  }

  return {
    board: {
      ...board,
      columns,
      overdue: computeOverdue(columns),
    },
    needsRefetch: false,
  };
}

/**
 * Идемпотентно применяет realtime-событие к кешу доски.
 * Возвращает `needsRefetch: true`, если событие ссылается на неизвестную локально задачу.
 */
export function applyBoardEvent(
  board: BoardDto,
  event: BoardEvent,
): { board: BoardDto; needsRefetch: boolean } {
  switch (event.type) {
    case 'task.created':
    case 'task.updated': {
      return upsertTask(board, event.payload as TaskDto);
    }

    case 'task.moved': {
      const payload = event.payload as TaskMovedPayload;
      const existing = findTask(board, payload.taskId);
      if (!existing) {
        return { board, needsRefetch: true };
      }
      if (existing.version >= payload.version) {
        return { board, needsRefetch: false };
      }

      const isOverdue =
        payload.stage === Stage.DELIVERY
          ? false
          : Boolean(existing.deadline && new Date(existing.deadline).getTime() < Date.now());

      return upsertTask(board, {
        ...existing,
        stage: payload.stage,
        rank: payload.rank,
        version: payload.version,
        isOverdue,
      });
    }

    case 'task.deleted': {
      const payload = event.payload as TaskDeletedPayload;
      let removed = false;
      const columns = board.columns.map((column) => {
        const nextTasks = column.tasks.filter((task) => task.id !== payload.taskId);
        if (nextTasks.length === column.tasks.length) return column;
        removed = true;
        return { ...column, tasks: nextTasks };
      });
      if (!removed) {
        return { board, needsRefetch: false };
      }
      return {
        board: {
          ...board,
          columns,
          overdue: computeOverdue(columns),
        },
        needsRefetch: false,
      };
    }

    case 'member.removed': {
      const payload = event.payload as MemberRemovedPayload;
      const targetUserId = payload.userId.toLowerCase();
      let changed = false;
      const columns = board.columns.map((column) => {
        let columnChanged = false;
        const nextTasks = column.tasks.map((task) => {
          if (task.assignee?.id.toLowerCase() !== targetUserId) return task;
          columnChanged = true;
          changed = true;
          return { ...task, assignee: null, version: task.version + 1 };
        });
        return columnChanged ? { ...column, tasks: nextTasks } : column;
      });
      if (!changed) {
        return { board, needsRefetch: false };
      }
      return {
        board: {
          ...board,
          columns,
        },
        needsRefetch: false,
      };
    }

    default:
      return { board, needsRefetch: false };
  }
}

/**
 * Подключается к Socket.IO-комнате доски проекта, применяет realtime-события
 * в кеш TanStack Query и отслеживает обрыв связи или отзыв доступа (FR-022, FR-023).
 */
export function useBoardSocket(
  projectId: string | undefined,
  options?: { enabled?: boolean },
): UseBoardSocketResult {
  const enabled = options?.enabled;
  const queryClient = useQueryClient();
  const sessionQuery = useSession();

  const currentUserId = sessionQuery.data?.id;
  const currentUserIdRef = useRef<string | undefined>(currentUserId);
  currentUserIdRef.current = currentUserId;
  const accessRevokedRef = useRef(false);

  const [isOffline, setIsOffline] = useState(false);
  const [accessRevoked, setAccessRevoked] = useState(false);
  const [accessRevokedMessage, setAccessRevokedMessage] = useState<string | null>(null);

  useEffect(() => {
    accessRevokedRef.current = false;
    setIsOffline(false);
    setAccessRevoked(false);
    setAccessRevokedMessage(null);
  }, [projectId]);

  useEffect(() => {
    if (!projectId || enabled === false) {
      return;
    }

    const socket = createBoardSocket();
    let active = true;
    let hasConnectedBefore = false;
    let wasDisconnected = false;
    let refreshingAuth = false;

    const isCurrentProject = (event: BoardEvent<unknown>): boolean =>
      active && event.projectId.toLowerCase() === projectId.toLowerCase();

    const handleConnect = () => {
      if (!active) return;

      socket.emit('board:join', { projectId }, (ack?: BoardJoinAck) => {
        if (!active) return;

        if (!ack?.ok) {
          accessRevokedRef.current = true;
          setAccessRevoked(true);
          setAccessRevokedMessage('У вас больше нет доступа к этой доске.');
          setIsOffline(false);
          socket.disconnect();
          return;
        }

        setIsOffline(false);

        if (hasConnectedBefore || wasDisconnected) {
          void queryClient.invalidateQueries({ queryKey: boardKey(projectId) });
          void queryClient.invalidateQueries({ queryKey: projectKey(projectId) });
          void queryClient.invalidateQueries({ queryKey: projectMembersKey(projectId) });
        }

        hasConnectedBefore = true;
        wasDisconnected = false;
      });
    };

    const handleDisconnect = () => {
      if (!active) return;
      if (!accessRevokedRef.current) {
        setIsOffline(true);
        wasDisconnected = true;
      }
    };

    const handleConnectError = (error: Error) => {
      if (!active) return;
      setIsOffline(true);
      wasDisconnected = true;

      if (error.message === 'unauthorized' && !refreshingAuth) {
        refreshingAuth = true;
        void refreshSession()
          .then((refreshed) => {
            if (!active) return;
            if (refreshed) {
              if (!accessRevokedRef.current) {
                socket.connect();
              }
              return;
            }
            socket.disconnect();
            void queryClient.invalidateQueries({ queryKey: SESSION_KEY });
          })
          .finally(() => {
            refreshingAuth = false;
          });
      }
    };

    const handleTaskEvent = (event: BoardEvent<unknown>) => {
      if (!isCurrentProject(event)) return;

      let needsRefetch = false;
      queryClient.setQueryData<BoardDto>(boardKey(projectId), (prev) => {
        if (!prev) return prev;
        const result = applyBoardEvent(prev, event);
        needsRefetch = result.needsRefetch;
        return result.board;
      });

      if (needsRefetch) {
        void queryClient.invalidateQueries({ queryKey: boardKey(projectId) });
      }
    };

    const handleMemberAdded = (event: BoardEvent<ProjectMemberDto>) => {
      if (!isCurrentProject(event)) return;

      const added = event.payload;
      queryClient.setQueryData<ProjectMemberDto[]>(projectMembersKey(projectId), (prev) => {
        if (!prev) return prev;
        const exists = prev.some(
          (member) => member.user.id.toLowerCase() === added.user.id.toLowerCase(),
        );
        return exists ? prev : [...prev, added];
      });
    };

    const handleMemberRemoved = (event: BoardEvent<MemberRemovedPayload>) => {
      if (!isCurrentProject(event)) return;

      const meId = currentUserIdRef.current;
      const removedUserId = event.payload.userId.toLowerCase();

      if (meId && removedUserId === meId.toLowerCase()) {
        accessRevokedRef.current = true;
        setAccessRevoked(true);
        setAccessRevokedMessage('Вас отключили от проекта или удалили из студии.');
        setIsOffline(false);
        socket.disconnect();
        void queryClient.cancelQueries({ queryKey: boardKey(projectId) });
        queryClient.removeQueries({ queryKey: boardKey(projectId) });
        queryClient.removeQueries({ queryKey: projectMembersKey(projectId) });
        void queryClient.invalidateQueries({ queryKey: STUDIOS_KEY });
        return;
      }

      queryClient.setQueryData<BoardDto>(boardKey(projectId), (prev) => {
        if (!prev) return prev;
        return applyBoardEvent(prev, event).board;
      });

      queryClient.setQueryData<ProjectMemberDto[]>(projectMembersKey(projectId), (prev) => {
        if (!prev) return prev;
        return prev.filter((member) => member.user.id.toLowerCase() !== removedUserId);
      });

      void queryClient.invalidateQueries({ queryKey: projectMembersKey(projectId) });
      void queryClient.invalidateQueries({ queryKey: boardKey(projectId) });
    };

    const handleAccessChanged = (event: BoardEvent<AccessChangedPayload>) => {
      if (!isCurrentProject(event)) return;

      const meId = currentUserIdRef.current;
      if (meId && event.payload.userId.toLowerCase() === meId.toLowerCase()) {
        void queryClient.invalidateQueries({ queryKey: projectKey(projectId) });
        void queryClient.invalidateQueries({ queryKey: boardKey(projectId) });
        void queryClient.invalidateQueries({ queryKey: projectMembersKey(projectId) });
        void queryClient.invalidateQueries({ queryKey: STUDIOS_KEY });
        toast.info('Ваши права в проекте обновлены');
        return;
      }

      void queryClient.invalidateQueries({ queryKey: projectMembersKey(projectId) });
      void queryClient.invalidateQueries({ queryKey: boardKey(projectId) });
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    socket.on('task.created', handleTaskEvent);
    socket.on('task.updated', handleTaskEvent);
    socket.on('task.moved', handleTaskEvent);
    socket.on('task.deleted', handleTaskEvent);
    socket.on('member.added', handleMemberAdded);
    socket.on('member.removed', handleMemberRemoved);
    socket.on('access.changed', handleAccessChanged);

    socket.connect();

    return () => {
      active = false;
      if (socket.connected) {
        socket.emit('board:leave', { projectId });
      }
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [projectId, enabled, queryClient]);

  return {
    isOffline,
    accessRevoked,
    accessRevokedMessage,
  };
}
