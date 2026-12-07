'use client';

import { useMemo } from 'react';

import { StudioRole } from '@hlopushka/shared';

/** Матрица прав текущего пользователя в студии и проекте (FR-011). */
export interface ProjectPermissions {
  isHead: boolean;
  canView: boolean;
  canMoveTasks: boolean;
  canManageTasks: boolean;
  canManage: boolean;
}

const NO_PERMISSIONS: ProjectPermissions = {
  isHead: false,
  canView: false,
  canMoveTasks: false,
  canManageTasks: false,
  canManage: false,
};

const MEMBER_PERMISSIONS: ProjectPermissions = {
  isHead: false,
  canView: true,
  canMoveTasks: true,
  canManageTasks: false,
  canManage: false,
};

const HEAD_PERMISSIONS: ProjectPermissions = {
  isHead: true,
  canView: true,
  canMoveTasks: true,
  canManageTasks: true,
  canManage: true,
};

/** Вычисляет права пользователя по его роли в студии (FR-011). */
export function getPermissions(myRole?: StudioRole | null): ProjectPermissions {
  if (myRole === StudioRole.HEAD) {
    return HEAD_PERMISSIONS;
  }
  if (myRole === StudioRole.MEMBER) {
    return MEMBER_PERMISSIONS;
  }
  return NO_PERMISSIONS;
}

/** Хук прав пользователя в студии и проекте с мемоизацией по `myRole`. */
export function usePermissions(myRole?: StudioRole | null): ProjectPermissions {
  return useMemo(() => getPermissions(myRole), [myRole]);
}
