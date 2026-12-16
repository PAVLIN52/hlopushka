import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../../src/app.module';
import { loadConfig } from '../../src/config/app.config';
import { configureHttpApp } from '../../src/config/http-app.config';
import { PrismaService } from '../../src/infrastructure/prisma/prisma.service';

/** Приложение для e2e-тестов — с той же настройкой, что и в `main.ts`. */
export async function createTestApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureHttpApp(app, loadConfig());
  await app.init();
  return app;
}

/** Очищает все таблицы между тестами. */
export async function resetDatabase(app: INestApplication): Promise<void> {
  await app
    .get(PrismaService)
    .$executeRawUnsafe(
      'TRUNCATE "StudioAiConnection", "TelegramPendingDraft", "TelegramMessageBuffer", "TelegramChatLink", "TelegramLinkCode", "Attachment", "InboxItem", "StudioStorageConnection", "ProjectEventParticipant", "ProjectEvent", "Task", "ProjectMember", "Project", "StudioMember", "Studio", "RefreshSession", "User" CASCADE',
    );
}

/** Зарегистрированный пользователь с «браузером», который хранит его cookie. */
export interface TestUser {
  id: string;
  name: string;
  email: string;
  agent: ReturnType<typeof request.agent>;
}

let counter = 0;

/** Регистрирует пользователя и возвращает агент с его сессией. */
export async function signUp(app: INestApplication, name: string): Promise<TestUser> {
  counter += 1;
  const email = `${name.toLowerCase()}-${counter}@e2e.test`;
  const agent = request.agent(app.getHttpServer());
  const response = await agent
    .post('/api/auth/register')
    .send({ name, email, password: 'secret123' })
    .expect(201);
  return { id: response.body.user.id as string, name, email, agent };
}

/** Создаёт студию от имени пользователя (он становится руководителем) и возвращает её id. */
export async function createStudio(head: TestUser, name = 'Кадр'): Promise<string> {
  return (await head.agent.post('/api/studios').send({ name }).expect(201)).body.id as string;
}

/** Руководитель добавляет пользователя в студию через API. */
export async function addToStudio(head: TestUser, studioId: string, user: TestUser, role: 'HEAD' | 'MEMBER' = 'MEMBER'): Promise<void> {
  await head.agent.post(`/api/studios/${studioId}/members`).send({ email: user.email, role }).expect(201);
}

/** Руководитель создаёт проект в студии и возвращает его id. */
export async function createProject(head: TestUser, studioId: string, body: Record<string, unknown> = { title: 'Клип' }): Promise<string> {
  return (await head.agent.post(`/api/studios/${studioId}/projects`).send(body).expect(201)).body.id as string;
}

/** Руководитель подключает сотрудника студии к проекту. */
export async function connect(head: TestUser, projectId: string, user: TestUser): Promise<void> {
  await head.agent.post(`/api/projects/${projectId}/members`).send({ userId: user.id }).expect(201);
}
