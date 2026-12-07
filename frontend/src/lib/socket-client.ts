import { io, type Socket } from 'socket.io-client';

/** Базовый адрес WebSocket-сервера (см. .env.example → NEXT_PUBLIC_WS_URL). */
export const WS_URL = (process.env.NEXT_PUBLIC_WS_URL ?? 'http://localhost:4000').replace(
  /\/+$/,
  '',
);

/**
 * Создаёт клиент Socket.IO для пространства `/board` с передачей cookie сессии.
 * Подключение запускается вручную (`autoConnect: false`), а при обрыве клиент
 * автоматически переподключается с задержкой от 1 до 10 секунд.
 */
export function createBoardSocket(): Socket {
  return io(`${WS_URL}/board`, {
    withCredentials: true,
    autoConnect: false,
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10_000,
  });
}
