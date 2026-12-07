import { IObserver } from './observer.interface';

/** Паттерн Observer. Управляет подписками и дожидается обработки события подписчиками. */
export interface ISubject<E> {
  subscribe(observer: IObserver<E>): void;
  unsubscribe(observer: IObserver<E>): void;
  notify(event: E): Promise<void>;
}
