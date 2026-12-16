import { ServiceUnavailableException } from '@nestjs/common';

import type { PrismaService } from '@/infrastructure/prisma/prisma.service';

import { HealthController } from './health.controller';

describe('HealthController', () => {
  it('возвращает status=ok и database=ok при живом соединении с БД', async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]) } as unknown as PrismaService;
    const controller = new HealthController(prisma);

    const result = await controller.check();
    expect(result.status).toBe('ok');
    expect(result.database).toBe('ok');
    expect(Number.isNaN(Date.parse(result.timestamp))).toBe(false);
  });

  it('бросает ServiceUnavailableException (503), если БД недоступна', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockRejectedValue(new Error('connection refused')),
    } as unknown as PrismaService;
    const controller = new HealthController(prisma);

    await expect(controller.check()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
