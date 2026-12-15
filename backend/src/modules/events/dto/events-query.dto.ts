import { IsISO8601, IsOptional, IsUUID } from 'class-validator';

/** Параметры фильтрации событий проекта по временному диапазону. */
export class EventsQueryDto {
  @IsOptional()
  @IsISO8601({ strict: true }, { message: 'Параметр from должен быть датой в формате ISO 8601' })
  public from?: string;

  @IsOptional()
  @IsISO8601({ strict: true }, { message: 'Параметр to должен быть датой в формате ISO 8601' })
  public to?: string;
}

/** Параметры фильтрации сводного календаря студии. */
export class StudioCalendarQueryDto extends EventsQueryDto {
  @IsOptional()
  @IsUUID('4', { message: 'Параметр projectId должен быть валидным UUID v4' })
  public projectId?: string;
}
