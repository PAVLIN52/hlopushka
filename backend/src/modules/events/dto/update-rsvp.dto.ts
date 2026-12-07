import { IsIn } from 'class-validator';

import { RsvpStatus, UpdateEventRsvpDto } from '@hlopushka/shared';

const ALLOWED_RSVP_STATUSES = [RsvpStatus.ACCEPTED, RsvpStatus.DECLINED] as const;

/** Тело запроса на обновление собственного RSVP-статуса участника события. */
export class UpdateRsvpDto implements UpdateEventRsvpDto {
  @IsIn(ALLOWED_RSVP_STATUSES, {
    message: 'Допустимые статусы ответа на приглашение: ACCEPTED или DECLINED',
  })
  public rsvpStatus: RsvpStatus;
}
