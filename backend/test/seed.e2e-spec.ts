import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

import { PrismaClient, Role, Stage } from '@prisma/client';

const run = promisify(execFile);

/** Запускает `prisma/seed.ts` так же, как `npm run seed`, но на тестовой базе из окружения. */
const seed = async (...args: string[]): Promise<void> => {
  await run(process.execPath, ['--import', 'tsx', 'prisma/seed.ts', ...args], {
    cwd: resolve(__dirname, '..'),
    env: process.env,
  });
};

describe('Демо-данные (T097)', () => {
  const prisma = new PrismaClient();

  const tasksOf = (title: string) =>
    prisma.task.findMany({ where: { project: { title } }, orderBy: [{ stage: 'asc' }, { rank: 'asc' }] });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE "Task", "ProjectMember", "Project", "RefreshSession", "User" CASCADE');
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('создаёт трёх пользователей и проект «Клип» с ролями из quickstart', async () => {
    await seed();

    const members = await prisma.projectMember.findMany({
      where: { project: { title: 'Клип' } },
      include: { user: { select: { email: true } } },
    });
    expect(Object.fromEntries(members.map((m) => [m.user.email, m.role]))).toEqual({
      'anya@hlopushka.test': Role.PRODUCER,
      'borya@hlopushka.test': Role.EDITOR,
      'vika@hlopushka.test': Role.CLIENT,
    });
  });

  it('10 задач во всех шести этапах, с просроченными и с задачей без исполнителя', async () => {
    await seed();

    const tasks = await tasksOf('Клип');
    const now = new Date();
    const overdue = tasks.filter((t) => t.deadline !== null && t.deadline < now && t.stage !== Stage.DELIVERY);

    expect(tasks).toHaveLength(10);
    expect(new Set(tasks.map((t) => t.stage))).toEqual(new Set(Object.values(Stage)));
    expect(overdue.map((t) => t.title).sort()).toEqual(['Снять интервью с солистом', 'Утвердить сценарий клипа']);
    expect(tasks.some((t) => t.assigneeId === null)).toBe(true);
    // В «Сдаче» дедлайн прошёл, но задача не считается просроченной (FR-015).
    expect(tasks.find((t) => t.stage === Stage.DELIVERY)?.deadline?.getTime()).toBeLessThan(now.getTime());
  });

  it('ключи порядка внутри колонки уникальны', async () => {
    await seed('--big');

    const tasks = await tasksOf('Нагрузочный проект (200 задач)');
    const keys = tasks.map((t) => `${t.stage}:${t.rank}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('повторный запуск возвращает демо-проект в исходное состояние, не трогая чужие проекты', async () => {
    await seed();
    const outsider = await prisma.user.create({ data: { name: 'Гость', email: 'guest@e2e.test', passwordHash: 'x' } });
    await prisma.project.create({
      data: { title: 'Клип', members: { create: { userId: outsider.id, role: Role.PRODUCER } } },
    });
    await prisma.task.deleteMany({ where: { project: { title: 'Клип', members: { some: { role: Role.EDITOR } } } } });

    await seed();

    expect(await prisma.user.count()).toBe(4);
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
