'use client';

import { Calendar, FolderKanban, Users } from 'lucide-react';
import Link from 'next/link';

import type { ProjectSummaryDto } from '@hlopushka/shared';

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';

import { CreateProjectDialog } from './create-project-dialog';

interface ProjectListProps {
  studioId: string;
  projects: ProjectSummaryDto[];
  isHead: boolean;
}

function formatDueDate(dueDate: string): string {
  const [year, month, day] = dueDate.split('-').map(Number);
  if (!year || !month || !day) return dueDate;
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(year, month - 1, day));
}

function formatMembersCount(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} участник`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} участника`;
  return `${count} участников`;
}

/** Список проектов студии с пустым состоянием (US2-1, US2-4, FR-007). */
export function ProjectList({ studioId, projects, isHead }: ProjectListProps) {
  if (projects.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed bg-background px-6 py-12 text-center">
        <div className="mb-3 flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <FolderKanban className="size-5" />
        </div>
        <h2 className="text-base font-medium">
          {isHead ? 'В студии пока нет проектов' : 'Пока нет доступных проектов'}
        </h2>
        <p className="mt-1 max-w-sm text-sm text-muted-foreground">
          {isHead
            ? 'Создайте первый проект, чтобы вести задачи на канбан-доске и подключать команду.'
            : 'Когда руководитель студии подключит вас к проекту, он появится здесь.'}
        </p>
        {isHead && (
          <div className="mt-5">
            <CreateProjectDialog studioId={studioId} />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {projects.map((project) => (
        <Card
          key={project.id}
          className="h-full justify-between transition-shadow hover:shadow-sm hover:ring-foreground/20"
        >
          <Link
            href={`/projects/${project.id}/board`}
            className="block flex-1 rounded-t-xl focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <CardHeader>
              <CardTitle className="line-clamp-1">{project.title}</CardTitle>
              <CardDescription className="line-clamp-2">
                {project.description ?? 'Без описания'}
              </CardDescription>
            </CardHeader>
          </Link>
          <CardContent className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
            <Link
              href={`/projects/${project.id}/members`}
              className="inline-flex items-center gap-1.5 rounded-sm transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <Users className="size-3.5" />
              {formatMembersCount(project.membersCount)}
            </Link>
            {project.dueDate && (
              <span className="inline-flex items-center gap-1.5">
                <Calendar className="size-3.5" />
                Сдача {formatDueDate(project.dueDate)}
              </span>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
