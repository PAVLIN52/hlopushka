import { ConflictException, ErrorCodes, ValidationException } from '@/core/exceptions';

import { CommandHistory, DEFAULT_MAX_HISTORY, type ICommand } from './index';

interface CounterState {
  value: number;
}

class AddCommand implements ICommand<number> {
  constructor(
    private readonly target: CounterState,
    private readonly delta: number,
  ) {}

  public execute(): Promise<number> {
    this.target.value += this.delta;
    return Promise.resolve(this.target.value);
  }

  public undo(): Promise<number> {
    this.target.value -= this.delta;
    return Promise.resolve(this.target.value);
  }
}

class FailingCommand implements ICommand<number> {
  constructor(
    private readonly options: {
      failOnExecute?: boolean;
      failOnUndo?: boolean;
      failOnRedo?: boolean;
    },
  ) {}

  private executed = false;

  public execute(): Promise<number> {
    if (!this.executed && this.options.failOnExecute) {
      return Promise.reject(new ValidationException('Ошибка выполнения', null, ErrorCodes.VALIDATION));
    }
    if (this.executed && this.options.failOnRedo) {
      return Promise.reject(
        new ConflictException('Ошибка повтора', null, ErrorCodes.TASK_VERSION_CONFLICT),
      );
    }
    this.executed = true;
    return Promise.resolve(1);
  }

  public undo(): Promise<number> {
    if (this.options.failOnUndo) {
      return Promise.reject(
        new ConflictException('Ошибка отмены', null, ErrorCodes.TASK_VERSION_CONFLICT),
      );
    }
    return Promise.resolve(0);
  }
}

describe('CommandHistory', () => {
  it('поддерживает базовый цикл execute / undo / redo и корректно обновляет флаги', async () => {
    const state: CounterState = { value: 0 };
    const history = new CommandHistory<number>();

    expect(history.size).toBe(0);
    expect(history.state()).toEqual({ canUndo: false, canRedo: false });

    await expect(history.execute(new AddCommand(state, 5))).resolves.toBe(5);
    await expect(history.execute(new AddCommand(state, 3))).resolves.toBe(8);
    expect(history.size).toBe(2);
    expect(history.state()).toEqual({ canUndo: true, canRedo: false });

    await expect(history.undo()).resolves.toBe(5);
    expect(state.value).toBe(5);
    expect(history.state()).toEqual({ canUndo: true, canRedo: true });

    await expect(history.undo()).resolves.toBe(0);
    expect(state.value).toBe(0);
    expect(history.state()).toEqual({ canUndo: false, canRedo: true });

    await expect(history.redo()).resolves.toBe(5);
    expect(state.value).toBe(5);
    expect(history.state()).toEqual({ canUndo: true, canRedo: true });

    await expect(history.redo()).resolves.toBe(8);
    expect(state.value).toBe(8);
    expect(history.state()).toEqual({ canUndo: true, canRedo: false });
  });

  it('отбрасывает хвост повтора при выполнении новой команды после undo', async () => {
    const state: CounterState = { value: 0 };
    const history = new CommandHistory<number>();

    await history.execute(new AddCommand(state, 10));
    await history.execute(new AddCommand(state, 20));
    await history.execute(new AddCommand(state, 30));

    await history.undo();
    await history.undo();
    expect(state.value).toBe(10);
    expect(history.canRedo()).toBe(true);

    await history.execute(new AddCommand(state, 5));
    expect(state.value).toBe(15);
    expect(history.size).toBe(2);
    expect(history.canRedo()).toBe(false);

    await expect(history.redo()).rejects.toMatchObject({
      code: ErrorCodes.NOTHING_TO_REDO,
    });
  });

  it('не добавляет команду в историю, если execute завершился ошибкой', async () => {
    const state: CounterState = { value: 1 };
    const history = new CommandHistory<number>();

    await history.execute(new AddCommand(state, 2));
    await expect(history.execute(new FailingCommand({ failOnExecute: true }))).rejects.toThrow(
      ValidationException,
    );

    expect(history.size).toBe(1);
    expect(state.value).toBe(3);
    expect(history.state()).toEqual({ canUndo: true, canRedo: false });
  });

  it('ограничивает глубину истории значением 50 по умолчанию и вытесняет самые старые команды', async () => {
    const state: CounterState = { value: 0 };
    const history = new CommandHistory<number>();

    for (let i = 1; i <= 55; i += 1) {
      await history.execute(new AddCommand(state, 1));
    }

    expect(history.size).toBe(DEFAULT_MAX_HISTORY);
    expect(state.value).toBe(55);

    let undoneCount = 0;
    while (history.canUndo()) {
      await history.undo();
      undoneCount += 1;
    }

    expect(undoneCount).toBe(50);
    expect(state.value).toBe(5);
  });

  it('бросает NOTHING_TO_UNDO и NOTHING_TO_REDO на границах истории', async () => {
    const state: CounterState = { value: 0 };
    const history = new CommandHistory<number>();

    await expect(history.undo()).rejects.toMatchObject({
      code: ErrorCodes.NOTHING_TO_UNDO,
    });
    await expect(history.redo()).rejects.toMatchObject({
      code: ErrorCodes.NOTHING_TO_REDO,
    });

    await history.execute(new AddCommand(state, 1));
    await expect(history.redo()).rejects.toMatchObject({
      code: ErrorCodes.NOTHING_TO_REDO,
    });

    await history.undo();
    await expect(history.undo()).rejects.toMatchObject({
      code: ErrorCodes.NOTHING_TO_UNDO,
    });
  });

  it('удаляет сломанную команду при ошибке undo, позволяя отменить предыдущую', async () => {
    const state: CounterState = { value: 0 };
    const history = new CommandHistory<number>();

    await history.execute(new AddCommand(state, 7));
    await history.execute(new FailingCommand({ failOnUndo: true }));
    expect(history.size).toBe(2);

    await expect(history.undo()).rejects.toMatchObject({
      code: ErrorCodes.TASK_VERSION_CONFLICT,
    });
    expect(history.size).toBe(1);
    expect(history.canUndo()).toBe(true);
    expect(history.canRedo()).toBe(false);

    await expect(history.undo()).resolves.toBe(0);
    expect(state.value).toBe(0);
    expect(history.canUndo()).toBe(false);
  });

  it('удаляет сломанную команду при ошибке redo, сохраняя возможность повторить следующую', async () => {
    const state: CounterState = { value: 0 };
    const history = new CommandHistory<number>();

    await history.execute(new AddCommand(state, 4));
    await history.execute(new FailingCommand({ failOnRedo: true }));
    await history.execute(new AddCommand(state, 6));

    await history.undo();
    await history.undo();
    expect(state.value).toBe(4);
    expect(history.size).toBe(3);

    await expect(history.redo()).rejects.toMatchObject({
      code: ErrorCodes.TASK_VERSION_CONFLICT,
    });
    expect(history.size).toBe(2);
    expect(history.canRedo()).toBe(true);

    await expect(history.redo()).resolves.toBe(10);
    expect(state.value).toBe(10);
    expect(history.canRedo()).toBe(false);
  });

  it('сохраняет команду и курсор при инфраструктурной ошибке (не CustomException) в undo и redo', async () => {
    const state: CounterState = { value: 0 };
    const history = new CommandHistory<number>();
    let failUndoOnce = true;
    let failRedoOnce = true;
    let executed = false;

    const flakyCommand: ICommand<number> = {
      execute(): Promise<number> {
        if (executed && failRedoOnce) {
          failRedoOnce = false;
          return Promise.reject(new Error('DB down on redo'));
        }
        executed = true;
        state.value += 5;
        return Promise.resolve(state.value);
      },
      undo(): Promise<number> {
        if (failUndoOnce) {
          failUndoOnce = false;
          return Promise.reject(new Error('DB down on undo'));
        }
        state.value -= 5;
        return Promise.resolve(state.value);
      },
    };

    await history.execute(flakyCommand);
    expect(history.size).toBe(1);
    expect(history.state()).toEqual({ canUndo: true, canRedo: false });

    await expect(history.undo()).rejects.toThrow('DB down on undo');
    expect(history.size).toBe(1);
    expect(history.state()).toEqual({ canUndo: true, canRedo: false });

    // Повторная попытка undo после восстановления инфраструктуры проходит успешно.
    await expect(history.undo()).resolves.toBe(0);
    expect(state.value).toBe(0);
    expect(history.size).toBe(1);
    expect(history.state()).toEqual({ canUndo: false, canRedo: true });

    await expect(history.redo()).rejects.toThrow('DB down on redo');
    expect(history.size).toBe(1);
    expect(history.state()).toEqual({ canUndo: false, canRedo: true });

    // Повторная попытка redo также сохранена и выполняется корректно.
    await expect(history.redo()).resolves.toBe(5);
    expect(state.value).toBe(5);
    expect(history.size).toBe(1);
    expect(history.state()).toEqual({ canUndo: true, canRedo: false });
  });

  it('SC-006: 10 команд → 10 undo возвращают исходное состояние, 10 redo — конечное', async () => {
    const state: CounterState = { value: 100 };
    const history = new CommandHistory<number>();
    const deltas = [1, 2, 3, 4, 5, -2, 7, -3, 9, 11];

    for (const delta of deltas) {
      await history.execute(new AddCommand(state, delta));
    }
    const finalValue = state.value;
    expect(finalValue).toBe(137);

    for (let i = 0; i < deltas.length; i += 1) {
      await history.undo();
    }
    expect(state.value).toBe(100);
    expect(history.state()).toEqual({ canUndo: false, canRedo: true });

    for (let i = 0; i < deltas.length; i += 1) {
      await history.redo();
    }
    expect(state.value).toBe(finalValue);
    expect(history.state()).toEqual({ canUndo: true, canRedo: false });
  });

  it('очищает историю через clear() и валидирует maxSize', async () => {
    expect(() => new CommandHistory(0)).toThrow(ValidationException);
    expect(() => new CommandHistory(-5)).toThrow(ValidationException);

    const state: CounterState = { value: 0 };
    const history = new CommandHistory<number>(3);
    await history.execute(new AddCommand(state, 1));
    history.clear();

    expect(history.size).toBe(0);
    expect(history.state()).toEqual({ canUndo: false, canRedo: false });
  });
});
