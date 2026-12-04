/**
 * Демо-данные для локальной разработки и показа: `npm run seed -w backend`.
 *
 * - Три пользователя из quickstart.md: Аня (продюсер), Боря (монтажёр), Вика (заказчик).
 * - Проект «Клип» с 10 задачами во всех шести этапах: есть просроченные задачи, задача без
 *   исполнителя и задача в «Сдаче» с прошедшим дедлайном, которая просроченной не считается.
 * - С флагом `--big` (`npm run seed -w backend -- --big`) ещё проект на 200 задач для замера
 *   SC-003 (доска открывается быстрее чем за 2 с).
 *
 * Повторный запуск возвращает демо-проекты в исходное состояние: они удаляются и создаются
 * заново, остальные данные базы не трогаются. Дедлайны считаются от текущего дня, поэтому
 * просроченные задачи остаются просроченными в любой день.
 *
 * Пароль у всех демо-пользователей одинаковый: DEMO_PASSWORD ниже.
 * Только для локальной базы — не используйте эти данные нигде ещё.
 */
import { Priority, PrismaClient, Role, Stage, TaskType } from '@prisma/client';
import * as argon2 from 'argon2';
import { generateNKeysBetween } from 'fractional-indexing';

const DEMO_PASSWORD = 'Klapper2026';

const DEMO_USERS = {
  anya: { name: 'Аня', email: 'anya@hlopushka.test', role: Role.PRODUCER },
  borya: { name: 'Боря', email: 'borya@hlopushka.test', role: Role.EDITOR },
  vika: { name: 'Вика', email: 'vika@hlopushka.test', role: Role.CLIENT },
} as const;

type DemoUserKey = keyof typeof DEMO_USERS;

/** Порядок колонок доски (как `STAGE_ORDER` в shared). */
const STAGES: readonly Stage[] = [
  Stage.PREPRODUCTION,
  Stage.SHOOTING,
  Stage.EDITING,
  Stage.COLOR,
  Stage.SOUND,
  Stage.DELIVERY,
];

const CLIP_TITLE = 'Клип';
const BIG_TITLE = 'Нагрузочный проект (200 задач)';
const BIG_TASKS = 200;

/** Задача демо-проекта. `deadlineInDays` — сдвиг от сегодняшнего дня, `null` — без дедлайна. */
interface DemoTask {
  title: string;
  description?: string;
  type: TaskType;
  stage: Stage;
  priority: Priority;
  assignee: DemoUserKey | null;
  deadlineInDays: number | null;
}

const CLIP_TASKS: DemoTask[] = [
  {
    title: 'Утвердить сценарий клипа',
    description: 'Согласовать с группой раскадровку и список сцен.',
    type: TaskType.OTHER,
    stage: Stage.PREPRODUCTION,
    priority: Priority.HIGH,
    assignee: 'anya',
    deadlineInDays: -2,
  },
  {
    title: 'Найти локацию для съёмки',
    type: TaskType.SHOOTING,
    stage: Stage.PREPRODUCTION,
    priority: Priority.MEDIUM,
    assignee: 'borya',
    deadlineInDays: 3,
  },
  {
    title: 'Составить график съёмочных дней',
    type: TaskType.OTHER,
    stage: Stage.PREPRODUCTION,
    priority: Priority.LOW,
    assignee: 'anya',
    deadlineInDays: null,
  },
  {
    title: 'Снять интервью с солистом',
    description: 'Две камеры, петличка и запасной рекордер.',
    type: TaskType.SHOOTING,
    stage: Stage.SHOOTING,
    priority: Priority.CRITICAL,
    assignee: 'borya',
    deadlineInDays: -1,
  },
  {
    title: 'Отснять перебивки в студии',
    type: TaskType.SHOOTING,
    stage: Stage.SHOOTING,
    priority: Priority.MEDIUM,
    assignee: 'borya',
    deadlineInDays: 5,
  },
  {
    title: 'Черновой монтаж первого куплета',
    type: TaskType.EDITING,
    stage: Stage.EDITING,
    priority: Priority.HIGH,
    assignee: 'borya',
    deadlineInDays: 7,
  },
  {
    title: 'Собрать графику для заставки',
    type: TaskType.GRAPHICS,
    stage: Stage.EDITING,
    priority: Priority.LOW,
    assignee: null,
    deadlineInDays: 10,
  },
  {
    title: 'Цветокоррекция студийных сцен',
    type: TaskType.COLOR,
    stage: Stage.COLOR,
    priority: Priority.MEDIUM,
    assignee: null,
    deadlineInDays: 12,
  },
  {
    title: 'Свести звук с фонограммой',
    type: TaskType.SOUND,
    stage: Stage.SOUND,
    priority: Priority.HIGH,
    assignee: null,
    deadlineInDays: 12,
  },
  {
    title: 'Финальный мастер для площадок',
    description: 'Дедлайн прошёл, но задача уже в «Сдаче» — просроченной не считается (FR-015).',
    type: TaskType.OTHER,
    stage: Stage.DELIVERY,
    priority: Priority.CRITICAL,
    assignee: 'anya',
    deadlineInDays: -3,
  },
];

/** Дата через `days` дней от сегодня, в 18:00 UTC. */
function daysFromToday(days: number): Date {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  date.setUTCHours(18, 0, 0, 0);
  return date;
}

/** Элемент списка по кругу: `cycle(xs, i)` = `xs[i % xs.length]`. */
function cycle<T>(list: readonly T[], i: number): T {
  return list[i % list.length] as T;
}

/** Задачи нагрузочного проекта: этапы, типы, приоритеты и исполнители по кругу. */
function bigProjectTasks(): DemoTask[] {
  const types = Object.values(TaskType);
  const priorities = Object.values(Priority);
  const assignees: Array<DemoUserKey | null> = ['anya', 'borya', null];
  return Array.from({ length: BIG_TASKS }, (_, i) => ({
    title: `Задача №${i + 1}`,
    type: cycle(types, i),
    stage: cycle(STAGES, i),
    priority: cycle(priorities, i),
    assignee: cycle(assignees, i),
    deadlineInDays: i % 5 === 0 ? null : (i % 40) - 10,
  }));
}

/** Создаёт демо-пользователей или оставляет существующих; возвращает их id. */
async function upsertUsers(prisma: PrismaClient): Promise<Record<DemoUserKey, string>> {
  const passwordHash = await argon2.hash(DEMO_PASSWORD, { type: argon2.argon2id });
  const ids = {} as Record<DemoUserKey, string>;
  for (const [key, { name, email }] of Object.entries(DEMO_USERS) as Array<[DemoUserKey, (typeof DEMO_USERS)[DemoUserKey]]>) {
    const user = await prisma.user.upsert({ where: { email }, update: {}, create: { name, email, passwordHash } });
    ids[key] = user.id;
  }
  return ids;
}

/**
 * Пересоздаёт демо-проект: удаляет прежний проект с тем же названием, где Аня — участник
 * (задачи и участники удаляются каскадом), и создаёт его заново в одной транзакции.
 */
async function recreateProject(
  prisma: PrismaClient,
  users: Record<DemoUserKey, string>,
  project: { title: string; description: string; dueInDays: number },
  tasks: DemoTask[],
): Promise<void> {
  // Ключи порядка внутри каждой колонки: как у задач, созданных через API (research.md R3).
  const ranks = new Map<Stage, string[]>(
    STAGES.map((stage) => [stage, generateNKeysBetween(null, null, tasks.filter((t) => t.stage === stage).length)]),
  );

  await prisma.$transaction(async (tx) => {
    await tx.project.deleteMany({ where: { title: project.title, members: { some: { userId: users.anya } } } });

    const created = await tx.project.create({
      data: {
        title: project.title,
        description: project.description,
        dueDate: daysFromToday(project.dueInDays),
        members: {
          create: (Object.keys(DEMO_USERS) as DemoUserKey[]).map((key) => ({ userId: users[key], role: DEMO_USERS[key].role })),
        },
      },
    });

    await tx.task.createMany({
      data: tasks.map((task) => ({
        projectId: created.id,
        title: task.title,
        description: task.description ?? null,
        type: task.type,
        stage: task.stage,
        rank: ranks.get(task.stage)?.shift() as string,
        priority: task.priority,
        assigneeId: task.assignee ? users[task.assignee] : null,
        deadline: task.deadlineInDays === null ? null : daysFromToday(task.deadlineInDays),
        authorId: users.anya,
      })),
    });
  });
}

async function main(): Promise<void> {
  const big = process.argv.includes('--big');
  const prisma = new PrismaClient();
  try {
    const users = await upsertUsers(prisma);
    await recreateProject(
      prisma,
      users,
      { title: CLIP_TITLE, description: 'Музыкальный клип для группы: студийная съёмка и интервью.', dueInDays: 14 },
      CLIP_TASKS,
    );
    if (big) {
      await recreateProject(
        prisma,
        users,
        { title: BIG_TITLE, description: 'Проект для замера скорости доски (SC-003).', dueInDays: 30 },
        bigProjectTasks(),
      );
    }

    console.log(`Демо-пользователи: ${Object.values(DEMO_USERS).map((u) => u.email).join(', ')}`);
    console.log(`Проект «${CLIP_TITLE}»: ${CLIP_TASKS.length} задач${big ? `; «${BIG_TITLE}»: ${BIG_TASKS} задач` : ''}`);
  } finally {
    // Принцип IV: соединение закрывается даже при ошибке.
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
