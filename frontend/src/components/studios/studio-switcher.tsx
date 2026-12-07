'use client';

import { Building2, Check, ChevronsUpDown, Plus } from 'lucide-react';
import { useParams, useRouter } from 'next/navigation';

import { StudioRole } from '@hlopushka/shared';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

import { useProject } from '@/features/projects/use-projects';
import { useStudios } from '@/features/studios/use-studios';

/** Переключатель студий в шапке (US2-8, FR-006, FR-007). */
export function StudioSwitcher() {
  const { data: studios } = useStudios();
  const params = useParams<{ studioId?: string; id?: string }>();
  const studioParam = typeof params.studioId === 'string' ? params.studioId : undefined;
  const projectParam = !studioParam && typeof params.id === 'string' ? params.id : undefined;
  const projectQuery = useProject(projectParam);
  const router = useRouter();

  if (!studios || studios.length === 0) return null;

  const activeStudioId = studioParam ?? projectQuery.data?.studioId;
  const activeStudio = studios.find((studio) => studio.id === activeStudioId) ?? studios[0];

  const handleSelect = (studioId: string) => {
    try {
      window.sessionStorage.setItem('hlopushka:lastStudioId', studioId);
    } catch {
      // Хранилище может быть недоступно в приватном режиме — игнорируем.
    }
    router.push(`/studios/${studioId}/projects`);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="outline" size="sm" className="max-w-56 justify-between gap-2">
            <span className="flex items-center gap-1.5 truncate">
              <Building2 className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{activeStudio?.name}</span>
            </span>
            <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
          </Button>
        }
      />
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Студии</DropdownMenuLabel>
          {studios.map((studio) => {
            const isActive = studio.id === activeStudioId;
            return (
              <DropdownMenuItem
                key={studio.id}
                onClick={() => handleSelect(studio.id)}
                className="flex items-center justify-between gap-2 py-1.5"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium">{studio.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {studio.myRole === StudioRole.HEAD ? 'Руководитель' : 'Сотрудник'} · проектов:{' '}
                    {studio.projectsCount}
                  </div>
                </div>
                {isActive && <Check className="size-4 shrink-0 text-primary" />}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => router.push('/studios/new')}>
          <Plus className="size-4" />
          Создать студию
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
