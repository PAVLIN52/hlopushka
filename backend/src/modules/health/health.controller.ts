import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';

import { Public } from '@/common/decorators/public.decorator';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';

/** Ответ публичного healthcheck-эндпоинта для Docker и reverse-proxy. */
export interface HealthCheckResponse {
  readonly status: 'ok';
  readonly database: 'ok';
  readonly timestamp: string;
}

/** Публичная проверка доступности бэкенда и соединения с PostgreSQL. */
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  public async check(): Promise<HealthCheckResponse> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return {
        status: 'ok',
        database: 'ok',
        timestamp: new Date().toISOString(),
      };
    } catch {
      throw new ServiceUnavailableException('База данных недоступна');
    }
  }
}
