import { IsBoolean } from 'class-validator';

import { UpdateTelegramNotificationsDto as UpdateTelegramNotificationsContract } from '@hlopushka/shared';

/** Тело запроса на переключение Telegram-уведомлений в профиле пользователя. */
export class UpdateTelegramNotificationsDto implements UpdateTelegramNotificationsContract {
  @IsBoolean({ message: 'Поле enabled должно быть логическим значением' })
  public enabled!: boolean;
}
