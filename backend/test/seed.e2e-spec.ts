import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

import { PrismaClient, Stage, StudioRole } from '@prisma/client';

const run = promisify(execFile);

/** Запускает `prisma/seed.ts` так же, как `npm run seed`, но на тестовой базе из окружения. */
const seed = async (...args: string[]): Promise<void> => {
  await run(process.execPath, ['--import', 'tsx', 'prisma/seed.ts', ...args], {
    cwd: resolve(__dirname, '..'),
    env: process.env,
  });
};

describe('Демо-данные (T097, T104)', () => {
  const prisma = new PrismaClient();

  const tasksOf = (title: string) =>
    prisma.task.findMany({ where: { project: { title } }, orderBy: [{ stage: 'asc' }, { rank: 'asc' }] });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE "Task", "ProjectMember", "Project", "StudioMember", "Studio", "RefreshSession", "User" CASCADE');
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('создаёт студию «Кадр» с руководителем Аней и проект «Клип» без Вики', async () => {
    await seed();

    const staff = await prisma.studioMember.findMany({
      where: { studio: { name: 'Кадр' } },
      include: { user: { select: { email: true } } },
    });
    expect(Object.fromEntries(staff.map((m) => [m.user.email, m.role]))).toEqual({
      'anya@hlopushka.test': StudioRole.HEAD,
      'borya@hlopushka.test': StudioRole.MEMBER,
      'vika@hlopushka.test': StudioRole.MEMBER,
    });

    const clip = await prisma.project.findFirstOrThrow({
      where: { title: 'Клип' },
      include: { studio: true, members: { include: { user: { select: { email: true } } } } },
    });
    expect(clip.studio.name).toBe('Кадр');
    expect(clip.members.map((m) => m.user.email).sort()).toEqual(['anya@hlopushka.test', 'borya@hlopushka.test']);
  });

  it('10 задач во всех четырёх этапах, с просроченными и с задачей без исполнителя', async () => {
    await seed();

    const tasks = await tasksOf('Клип');
    const now = new Date();
    const overdue = tasks.filter((t) => t.deadline !== null && t.deadline < now && t.stage !== Stage.DONE);

    expect(tasks).toHaveLength(10);
    expect(new Set(tasks.map((t) => t.stage))).toEqual(new Set(Object.values(Stage)));
    expect(overdue.map((t) => t.title).sort()).toEqual(['Снять интервью с солистом', 'Утвердить сценарий клипа']);
    expect(tasks.some((t) => t.assigneeId === null)).toBe(true);
    // В «Готово» есть задача с прошедшим дедлайном, но она не считается просроченной (FR-015).
    expect(
      tasks.some((t) => t.stage === Stage.DONE && t.deadline !== null && t.deadline.getTime() < now.getTime()),
    ).toBe(true);
  });

  it('ключи порядка внутри колонки уникальны', async () => {
    await seed('--big');

    const tasks = await tasksOf('Нагрузочный проект (200 задач)');
    const keys = tasks.map((t) => `${t.stage}:${t.rank}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('повторный запуск возвращает демо-студию в исходное состояние, не трогая чужие студии', async () => {
    await seed();
    const outsider = await prisma.user.create({ data: { name: 'Гость', email: 'guest@e2e.test', passwordHash: 'x' } });
    await prisma.studio.create({
      data: {
        name: 'Кадр',
        members: { create: { userId: outsider.id, role: StudioRole.HEAD } },
        projects: { create: { title: 'Клип', members: { create: { userId: outsider.id } } } },
      },
    });
    await prisma.task.deleteMany({ where: { project: { title: 'Клип', studio: { members: { some: { user: { email: 'anya@hlopushka.test' } } } } } } });

    await seed();

    expect(await prisma.user.count()).toBe(4);
    expect(await prisma.studio.count({ where: { name: 'Кадр' } })).toBe(2);
    expect(await prisma.project.count({ where: { title: 'Клип' } })).toBe(2);
    expect(await tasksOf('Клип')).toHaveLength(10);
  });

  it('без флага --big нагрузочного проекта нет, с флагом в нём 200 задач', async () => {
    await seed();
    expect(await prisma.project.count({ where: { title: 'Нагрузочный проект (200 задач)' } })).toBe(0);

    await seed('--big');
    expect(await tasksOf('Нагрузочный проект (200 задач)')).toHaveLength(200);
  });
});
