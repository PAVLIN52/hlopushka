/** Информация о смене версии сущности после отмены или повтора команды. */
export interface CommandVersionTransition {
  targetId: string;
  fromVersion: number;
  toVersion: number;
}

/** Паттерн Command. Интерфейс обратимой команды. */
export interface ICommand<T = unknown> {
  execute(): Promise<T>;
  undo(): Promise<T>;
  lastTransition?(): CommandVersionTransition | null;
  onSiblingVersionChanged?(targetId: string, fromVersion: number, toVersion: number): void;
}
