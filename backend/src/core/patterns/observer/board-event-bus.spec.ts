import type { BoardEvent } from '@hlopushka/shared';

import { AppLogger } from '../singleton';

import { BoardEventBus } from './board-event-bus';

const event: BoardEvent = {
  type: 'task.deleted',
  projectId: 'project',
  actorId: 'actor',
  occurredAt: '2026-12-04T00:00:00.000Z',
  payload: { taskId: 'task' },
};

describe('BoardEventBus', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('уведомляет подписчиков один раз и отписывает наблюдателя', async () => {
    const bus = new BoardEventBus();
    const observer = { update: jest.fn() };
    bus.subscribe(observer);
    bus.subscribe(observer);

    await bus.notify(event);
    expect(observer.update).toHaveBeenCalledTimes(1);
    expect(observer.update).toHaveBeenCalledWith(event);

    bus.unsubscribe(observer);
    await bus.notify(event);
    expect(observer.update).toHaveBeenCalledTimes(1);
  });

  it('записывает синхронные и асинхронные ошибки, дожидаясь остальных наблюдателей', async () => {
    const bus = new BoardEventBus();
    const logError = jest
      .spyOn(AppLogger.getInstance(), 'error')
      .mockImplementation(() => undefined);
    const notified = jest.fn();
    bus.subscribe({
      update: () => {
        throw new Error('sync failure');
      },
    });
    bus.subscribe({
      update: async () => {
        throw new Error('async failure');
      },
    });
    bus.subscribe({
      async update(received) {
        await Promise.resolve();
        notified(received);
      },
    });

    await bus.notify(event);
    expect(notified).toHaveBeenCalledWith(event);
    expect(logError).toHaveBeenCalledTimes(2);
    expect(logError).toHaveBeenCalledWith(
      expect.stringContaining('sync failure'),
      'BoardEventBus',
      expect.any(String),
    );
    expect(logError).toHaveBeenCalledWith(
      expect.stringContaining('async failure'),
      'BoardEventBus',
      expect.any(String),
    );
  });
});
