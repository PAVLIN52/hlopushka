import type { BoardEvent } from '@hlopushka/shared';

import { AppLogger } from '../singleton';

import { IObserver } from './observer.interface';
import { ISubject } from './subject.interface';

/** Паттерн Observer. Доставляет события доски наблюдателям и изолирует сбои каждого из них. */
export class BoardEventBus implements ISubject<BoardEvent> {
  private readonly observers = new Set<IObserver<BoardEvent>>();
  private readonly logger = AppLogger.getInstance();

  public subscribe(observer: IObserver<BoardEvent>): void {
    this.observers.add(observer);
  }

  public unsubscribe(observer: IObserver<BoardEvent>): void {
    this.observers.delete(observer);
  }

  public async notify(event: BoardEvent): Promise<void> {
    await Promise.all(
      [...this.observers].map(async (observer) => {
        try {
          await observer.update(event);
        } catch (error) {
          this.logger.error(
            `Ошибка наблюдателя (${event.type}, проект ${event.projectId}): ${String(error)}`,
            BoardEventBus.name,
            error instanceof Error ? error.stack : undefined,
          );
        }
      }),
    );
  }
}
