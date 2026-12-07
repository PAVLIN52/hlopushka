import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { StudioRole } from '@hlopushka/shared';

import { getPermissions, usePermissions } from './use-permissions';

describe('getPermissions', () => {
  it('выдаёт полные права руководителю студии (HEAD)', () => {
    expect(getPermissions(StudioRole.HEAD)).toEqual({
      isHead: true,
      canView: true,
      canMoveTasks: true,
      canManageTasks: true,
      canManage: true,
    });
  });

  it('выдаёт сотруднику (MEMBER) только просмотр и перемещение задач', () => {
    expect(getPermissions(StudioRole.MEMBER)).toEqual({
      isHead: false,
      canView: true,
      canMoveTasks: true,
      canManageTasks: false,
      canManage: false,
    });
  });

  it('запрещает все действия при роли null', () => {
    expect(getPermissions(null)).toEqual({
      isHead: false,
      canView: false,
      canMoveTasks: false,
      canManageTasks: false,
      canManage: false,
    });
  });

  it('запрещает все действия при роли undefined', () => {
    expect(getPermissions(undefined)).toEqual({
      isHead: false,
      canView: false,
      canMoveTasks: false,
      canManageTasks: false,
      canManage: false,
    });
  });
});

describe('usePermissions', () => {
  it('возвращает мемоизированные права и обновляет их при смене роли', () => {
    const { result, rerender } = renderHook(
      ({ role }: { role?: StudioRole | null }) => usePermissions(role),
      { initialProps: { role: StudioRole.MEMBER as StudioRole | null | undefined } },
    );

    const memberPermissions = result.current;
    expect(memberPermissions).toEqual({
      isHead: false,
      canView: true,
      canMoveTasks: true,
      canManageTasks: false,
      canManage: false,
    });

    rerender({ role: StudioRole.MEMBER });
    expect(result.current).toBe(memberPermissions);

    rerender({ role: StudioRole.HEAD });
    expect(result.current).toEqual({
      isHead: true,
      canView: true,
      canMoveTasks: true,
      canManageTasks: true,
      canManage: true,
    });

    rerender({ role: null });
    expect(result.current).toEqual({
      isHead: false,
      canView: false,
      canMoveTasks: false,
      canManageTasks: false,
      canManage: false,
    });
  });
});
