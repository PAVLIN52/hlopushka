import { Module } from '@nestjs/common';

import { HealthController } from './health.controller';

/** Модуль публичного healthcheck-эндпоинта `/api/health`. */
@Module({
  controllers: [HealthController],
})
export class HealthModule {}
