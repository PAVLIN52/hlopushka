/**
 * Демо-данные для локальной разработки и показа: `npm run seed -w backend`.
 *
 * - Три пользователя из quickstart.md и студия «Кадр»: Аня — руководитель, Боря и Вика —
 *   сотрудники.
 * - Проект «Клип» в студии с участниками Аня и Боря (Вика к нему не подключена) и 10
 *   задачами во всех шести этапах: есть просроченные задачи, задача без исполнителя и задача
 *   в «Сдаче» с прошедшим дедлайном, которая просроченной не считается.
 * - С флагом `--big` (`npm run seed -w backend -- --big`) ещё проект на 200 задач для замера
 *   SC-003 (доска открывается быстрее чем за 2 с).
 *
 * Повторный запуск возвращает демо-студию в исходное состояние: она удаляется вместе с
 * проектами и создаётся заново, остальные данные базы не трогаются. Дедлайны считаются от текущего дня, поэтому
 * просроченные задачи остаются просроченными в любой день.
 *
 * Пароль у всех демо-пользователей одинаковый: DEMO_PASSWORD ниже.
 * Только для локальной базы — не используйте эти данные нигде ещё.
 */
import {
  InboxSource,
  InboxStatus,
  Prisma,
  Priority,
  PrismaClient,
  RsvpStatus,
  Stage,
  StorageProvider,
  StudioRole,
  TaskType,
} from '@prisma/client';
import * as argon2 from 'argon2';
import { generateNKeysBetween } from 'fractional-indexing';

const DEMO_PASSWORD = 'Klapper2026';

const DEMO_USERS = {
  anya: { name: 'Аня', email: 'anya@hlopushka.test', role: StudioRole.HEAD },
  borya: { name: 'Боря', email: 'borya@hlopushka.test', role: StudioRole.MEMBER },
  vika: { name: 'Вика', email: 'vika@hlopushka.test', role: StudioRole.MEMBER },
} as const;

type DemoUserKey = keyof typeof DEMO_USERS;

/** Порядок колонок доски (как `STAGE_ORDER` в shared). */
const STAGES: readonly Stage[] = [Stage.TODO, Stage.IN_PROGRESS, Stage.DONE, Stage.REVISIONS];

const STUDIO_NAME = 'Кадр';
const CLIP_TITLE = 'Клип';
/** Участники демо-проектов: Вика в студии, но к проектам не подключена. */
const PROJECT_MEMBERS: readonly DemoUserKey[] = ['anya', 'borya'];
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
    stage: Stage.TODO,
    priority: Priority.HIGH,
    assignee: 'anya',
    deadlineInDays: -2,
  },
  {
    title: 'Найти локацию для съёмки',
    type: TaskType.SHOOTING,
    stage: Stage.TODO,
    priority: Priority.MEDIUM,
    assignee: 'borya',
    deadlineInDays: 3,
  },
  {
    title: 'Составить график съёмочных дней',
    type: TaskType.OTHER,
    stage: Stage.TODO,
    priority: Priority.LOW,
    assignee: 'anya',
    deadlineInDays: null,
  },
  {
    title: 'Снять интервью с солистом',
    description: 'Две камеры, петличка и запасной рекордер.',
    type: TaskType.SHOOTING,
    stage: Stage.IN_PROGRESS,
    priority: Priority.CRITICAL,
    assignee: 'borya',
    deadlineInDays: -1,
  },
  {
    title: 'Отснять перебивки в студии',
    type: TaskType.SHOOTING,
    stage: Stage.IN_PROGRESS,
    priority: Priority.MEDIUM,
    assignee: 'borya',
    deadlineInDays: 5,
  },
  {
    title: 'Черновой монтаж первого куплета',
    type: TaskType.EDITING,
    stage: Stage.IN_PROGRESS,
    priority: Priority.HIGH,
    assignee: 'borya',
    deadlineInDays: 7,
  },
  {
    title: 'Собрать графику для заставки',
    type: TaskType.GRAPHICS,
    stage: Stage.REVISIONS,
    priority: Priority.LOW,
    assignee: null,
    deadlineInDays: 10,
  },
  {
    title: 'Цветокоррекция студийных сцен',
    type: TaskType.COLOR,
    stage: Stage.REVISIONS,
    priority: Priority.MEDIUM,
    assignee: null,
    deadlineInDays: 12,
  },
  {
    title: 'Свести звук с фонограммой',
    type: TaskType.SOUND,
    stage: Stage.DONE,
    priority: Priority.HIGH,
    assignee: null,
    deadlineInDays: 12,
  },
  {
    title: 'Финальный мастер для площадок',
    description: 'Дедлайн прошёл, но задача уже в «Готово» — просроченной не считается (FR-015).',
    type: TaskType.OTHER,
    stage: Stage.DONE,
    priority: Priority.CRITICAL,
    assignee: 'anya',
    deadlineInDays: -3,
  },
];

/** Смена / событие демо-проекта. */
interface DemoEvent {
  title: string;
  description?: string;
  location?: string;
  dayOffset: number;
  startHourUtc: number;
  endHourUtc: number;
  allDay?: boolean;
  participants: Array<{ user: DemoUserKey; rsvpStatus: RsvpStatus }>;
}

const CLIP_EVENTS: DemoEvent[] = [
  {
    title: 'Скаут локации и замер света',
    description: 'Осмотр павильона, проверка питания 380В и схемы подвеса.',
    location: 'Кинозавод «Москино», павильон №2',
    dayOffset: 1,
    startHourUtc: 9,
    endHourUtc: 12,
    participants: [
      { user: 'anya', rsvpStatus: RsvpStatus.ACCEPTED },
      { user: 'borya', rsvpStatus: RsvpStatus.PENDING },
    ],
  },
  {
    title: 'Основная съёмочная смена (клип)',
    description: 'Две камеры RED, дым-машина, мотор 10:00.',
    location: 'Студия «Свет», ул. Правды 24с3',
    dayOffset: 4,
    startHourUtc: 7,
    endHourUtc: 19,
    participants: [
      { user: 'anya', rsvpStatus: RsvpStatus.ACCEPTED },
      { user: 'borya', rsvpStatus: RsvpStatus.ACCEPTED },
    ],
  },
  {
    title: 'Продюсерский созвон с лейблом',
    description: 'Утверждение финальной версии и графика релиза.',
    location: 'Онлайн (Zoom)',
    dayOffset: 8,
    startHourUtc: 13,
    endHourUtc: 14,
    participants: [{ user: 'anya', rsvpStatus: RsvpStatus.ACCEPTED }],
  },
];

/** Материал в «Пачке» демо-проекта. */
interface DemoInboxItem {
  title: string;
  summary: string;
  rawText?: string;
  source: InboxSource;
  status: InboxStatus;
  sender?: string;
  attachment?: {
    name: string;
    mimeType: string;
    sizeBytes: number;
    webViewLink: string;
  };
}

const CLIP_INBOX_ITEMS: DemoInboxItem[] = [
  {
    title: 'Референсы по свету и цвету от режиссёра',
    summary: 'Подборка кадров для студийных сцен и пожелания по контрасту.',
    rawText: 'Нужен тёплый контровой свет и мягкий дым на общих планах.',
    source: InboxSource.MANUAL,
    status: InboxStatus.NEW,
    sender: 'Режиссёр',
    attachment: {
      name: 'lighting-references.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 4_820_000,
      webViewLink: 'https://drive.google.com/file/d/demo-lighting-refs/view',
    },
  },
  {
    title: 'Таймкоды правок по черновому монтажу',
    summary: 'Комментарии продюсера к первому куплету и перебивкам.',
    rawText: '00:14 — подрезать паузу на 6 кадров; 00:42 — заменить крупный план солиста.',
    source: InboxSource.MANUAL,
    status: InboxStatus.FILED,
    sender: 'Аня',
  },
];

/** Дата через `days` дней от сегодня, в указанный час UTC. */
function dateAtHourUtc(days: number, hourUtc: number): Date {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  date.setUTCHours(hourUtc, 0, 0, 0);
  return date;
}

/** Дата через `days` дней от сегодня, в 18:00 UTC. */
function daysFromToday(days: number): Date {
  return dateAtHourUtc(days, 18);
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

/** Демо-проект студии. */
interface DemoProject {
  title: string;
  description: string;
  dueInDays: number;
  tasks: DemoTask[];
  events?: DemoEvent[];
  inboxItems?: DemoInboxItem[];
}

/**
 * Пересоздаёт демо-студию: удаляет прежнюю студию с тем же названием, где Аня —
 * руководитель (проекты, участники и задачи удаляются каскадом), и создаёт её заново с
 * проектами в одной транзакции.
 */
async function recreateStudio(prisma: PrismaClient, users: Record<DemoUserKey, string>, projects: DemoProject[]): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.studio.deleteMany({ where: { name: STUDIO_NAME, members: { some: { userId: users.anya, role: StudioRole.HEAD } } } });

    const studio = await tx.studio.create({
      data: {
        name: STUDIO_NAME,
        members: {
          create: (Object.keys(DEMO_USERS) as DemoUserKey[]).map((key) => ({ userId: users[key], role: DEMO_USERS[key].role })),
        },
      },
    });

    for (const project of projects) {
      await createProject(tx, studio.id, users, project);
    }
  }, { timeout: 30_000 });
}

/** Создаёт проект студии с участниками и задачами. */
async function createProject(
  tx: Prisma.TransactionClient,
  studioId: string,
  users: Record<DemoUserKey, string>,
  project: DemoProject,
): Promise<void> {
  // Ключи порядка внутри каждой колонки: как у задач, созданных через API (research.md R3).
  const ranks = new Map<Stage, string[]>(
    STAGES.map((stage) => [stage, generateNKeysBetween(null, null, project.tasks.filter((t) => t.stage === stage).length)]),
  );

  const created = await tx.project.create({
    data: {
      studioId,
      title: project.title,
      description: project.description,
      dueDate: daysFromToday(project.dueInDays),
      members: { create: PROJECT_MEMBERS.map((key) => ({ userId: users[key] })) },
    },
  });

  await tx.task.createMany({
    data: project.tasks.map((task) => ({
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

  for (const event of project.events ?? []) {
    await tx.projectEvent.create({
      data: {
        projectId: created.id,
        title: event.title,
        description: event.description ?? null,
        location: event.location ?? null,
        startAt: dateAtHourUtc(event.dayOffset, event.startHourUtc),
        endAt: dateAtHourUtc(event.dayOffset, event.endHourUtc),
        allDay: event.allDay ?? false,
        createdById: users.anya,
        participants: {
          create: event.participants.map((p) => ({
            userId: users[p.user],
            rsvpStatus: p.rsvpStatus,
            respondedAt: p.rsvpStatus === RsvpStatus.PENDING ? null : new Date(),
          })),
        },
      },
    });
  }

  for (const item of project.inboxItems ?? []) {
    const createdItem = await tx.inboxItem.create({
      data: {
        studioId,
        projectId: created.id,
        source: item.source,
        title: item.title,
        summary: item.summary,
        rawText: item.rawText ?? null,
        sender: item.sender ?? null,
        status: item.status,
        createdById: users.anya,
      },
    });

    if (item.attachment) {
      await tx.attachment.create({
        data: {
          projectId: created.id,
          inboxItemId: createdItem.id,
          provider: StorageProvider.EXTERNAL_LINK,
          providerFileId: `demo-${createdItem.id}`,
          name: item.attachment.name,
          mimeType: item.attachment.mimeType,
          sizeBytes: BigInt(item.attachment.sizeBytes),
          webViewLink: item.attachment.webViewLink,
          uploadedById: users.anya,
        },
      });
    }
  }
}

async function main(): Promise<void> {
  const big = process.argv.includes('--big');
  const prisma = new PrismaClient();
  try {
    const users = await upsertUsers(prisma);
    const projects: DemoProject[] = [
      {
        title: CLIP_TITLE,
        description: 'Музыкальный клип для группы: студийная съёмка и интервью.',
        dueInDays: 14,
        tasks: CLIP_TASKS,
        events: CLIP_EVENTS,
        inboxItems: CLIP_INBOX_ITEMS,
      },
    ];
    if (big) {
      projects.push({ title: BIG_TITLE, description: 'Проект для замера скорости доски (SC-003).', dueInDays: 30, tasks: bigProjectTasks() });
    }
    await recreateStudio(prisma, users, projects);

    console.log(`Демо-пользователи: ${Object.values(DEMO_USERS).map((u) => u.email).join(', ')}`);
    console.log(`Студия «${STUDIO_NAME}», проект «${CLIP_TITLE}»: ${CLIP_TASKS.length} задач${big ? `; «${BIG_TITLE}»: ${BIG_TASKS} задач` : ''}`);
  } finally {
    // Принцип IV: соединение закрывается даже при ошибке.
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
