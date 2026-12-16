import { Module } from '@nestjs/common';

import { StudiosModule } from '@/modules/studios/studios.module';

import { AiController } from './ai.controller';
import { AiRepository } from './ai.repository';
import { AiService } from './ai.service';

/**
 * Модуль управления собственными Gemini API-ключами студий (BYOK) и выбора
 * активной стратегии ИИ-анализа (`IAiMessageAnalyzer`) для каждой студии.
 */
@Module({
  imports: [StudiosModule],
  controllers: [AiController],
  providers: [AiRepository, AiService],
  exports: [AiService, AiRepository],
})
export class AiModule {}
