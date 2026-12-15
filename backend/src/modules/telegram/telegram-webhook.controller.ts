import { Controller, Headers, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { Request } from 'express';

import { Public } from '@/common/decorators/public.decorator';
import type { ITelegramUpdate } from '@/infrastructure/telegram/telegram-client.interface';

import { TelegramService } from './telegram.service';

/**
 * Публичный webhook-эндпоинт Telegram Bot API (`POST /api/telegram/webhook`).
 *
 * Защищён проверкой секретного заголовка `X-Telegram-Bot-Api-Secret-Token` в constant-time
 * и точечным rate-limit (`ThrottlerGuard`, 120 req/min). Тело читается напрямую из `req.body`,
 * чтобы глобальный `ValidationPipe` (`forbidNonWhitelisted`) не отклонял произвольные поля Bot API.
 */
@Controller('telegram')
export class TelegramWebhookController {
  constructor(private readonly telegram: TelegramService) {}

  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  public async handleWebhook(
    @Headers('x-telegram-bot-api-secret-token') secret: string | undefined,
    @Req() req: Request,
  ): Promise<{ ok: true }> {
    this.telegram.verifyWebhookSecret(secret);

    const payload: unknown = req.body;
    if (typeof payload === 'object' && payload !== null && !Array.isArray(payload)) {
      await this.telegram.handleUpdate(payload as ITelegramUpdate);
    }

    return { ok: true };
  }
}
