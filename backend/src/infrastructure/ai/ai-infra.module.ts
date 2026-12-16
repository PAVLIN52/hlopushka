import { Global, Module } from '@nestjs/common';

import { FallbackHeuristicAiAnalyzer, IAiMessageAnalyzer } from '@/core/patterns/strategy';

import { APP_CONFIG, AppConfig } from '@/config/app.config';
import { ConfigModule } from '@/config/config.module';

import { AI_MESSAGE_ANALYZER } from './ai-provider.token';
import { GeminiAiProvider } from './gemini-ai.provider';

/**
 * Глобальный инфраструктурный модуль ИИ-анализа входящих сообщений.
 *
 * Связывает DI-токен `AI_MESSAGE_ANALYZER` с конкретной реализацией стратегии
 * `IAiMessageAnalyzer` (паттерн Strategy, принцип V): при заданной конфигурации
 * `config.gemini` используется `GeminiAiProvider`, иначе — локальный
 * `FallbackHeuristicAiAnalyzer`.
 */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: AI_MESSAGE_ANALYZER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): IAiMessageAnalyzer =>
        config.gemini ? new GeminiAiProvider(config.gemini) : new FallbackHeuristicAiAnalyzer(),
    },
  ],
  exports: [AI_MESSAGE_ANALYZER],
})
export class AiInfraModule {}
