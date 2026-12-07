import { ICalendarExportPayload, ICalendarExportStrategy } from './calendar-export.strategy';

/**
 * Паттерн Strategy (контекст). Делегирует формирование `.ics`-документа текущей стратегии экспорта.
 */
export class CalendarExporter {
  private strategy: ICalendarExportStrategy;

  /**
   * @param strategy начальная стратегия экспорта календаря
   */
  constructor(strategy: ICalendarExportStrategy) {
    this.strategy = strategy;
  }

  /** Переключает текущую стратегию экспорта календаря. */
  public setStrategy(strategy: ICalendarExportStrategy): void {
    this.strategy = strategy;
  }

  /** Формирует `.ics`-документ с помощью активной стратегии. */
  public build(payload: ICalendarExportPayload): string {
    return this.strategy.export(payload);
  }
}
