/** Паттерн Observer. Получатель событий, который может выполнять асинхронную обработку. */
export interface IObserver<E> {
  update(event: E): void | Promise<void>;
}
