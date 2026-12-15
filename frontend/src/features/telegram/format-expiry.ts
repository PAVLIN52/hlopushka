/**
 * Форматирует оставшееся время действия одноразового кода привязки Telegram
 * в строку вида `14 мин 05 сек` или `42 сек`. Возвращает `null`, если дата
 * некорректна или срок уже истёк.
 */
export function formatCodeRemainingTime(
  expiresAtIso: string,
  nowMs: number = Date.now(),
): string | null {
  const target = Date.parse(expiresAtIso);
  if (Number.isNaN(target) || !Number.isFinite(nowMs) || target <= nowMs) {
    return null;
  }

  const sec = Math.ceil((target - nowMs) / 1000);
  if (sec < 60) {
    return `${sec} сек`;
  }

  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  return `${mins} мин ${remSec.toString().padStart(2, '0')} сек`;
}
