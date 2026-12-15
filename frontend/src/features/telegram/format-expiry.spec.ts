import { describe, expect, it } from 'vitest';

import { formatCodeRemainingTime } from './format-expiry';

const BASE_NOW = Date.parse('2026-12-15T12:00:00.000Z');

describe('formatCodeRemainingTime', () => {
  it('форматирует минуты и секунды с ведущим нулём для будущей даты', () => {
    const expires = new Date(BASE_NOW + (14 * 60 + 5) * 1000).toISOString();
    expect(formatCodeRemainingTime(expires, BASE_NOW)).toBe('14 мин 05 сек');

    const exactMinute = new Date(BASE_NOW + 60 * 1000).toISOString();
    expect(formatCodeRemainingTime(exactMinute, BASE_NOW)).toBe('1 мин 00 сек');

    const multiMinute = new Date(BASE_NOW + (3 * 60 + 42) * 1000).toISOString();
    expect(formatCodeRemainingTime(multiMinute, BASE_NOW)).toBe('3 мин 42 сек');
  });

  it('форматирует значения меньше минуты только в секундах с округлением вверх', () => {
    const fortyFiveSec = new Date(BASE_NOW + 45 * 1000).toISOString();
    expect(formatCodeRemainingTime(fortyFiveSec, BASE_NOW)).toBe('45 сек');

    const subSecond = new Date(BASE_NOW + 100).toISOString();
    expect(formatCodeRemainingTime(subSecond, BASE_NOW)).toBe('1 сек');

    const fiftyNineSec = new Date(BASE_NOW + 59 * 1000).toISOString();
    expect(formatCodeRemainingTime(fiftyNineSec, BASE_NOW)).toBe('59 сек');

    const rolloverToMinute = new Date(BASE_NOW + 59_001).toISOString();
    expect(formatCodeRemainingTime(rolloverToMinute, BASE_NOW)).toBe('1 мин 00 сек');
  });

  it('возвращает null при точном совпадении с моментом истечения', () => {
    const exactNow = new Date(BASE_NOW).toISOString();
    expect(formatCodeRemainingTime(exactNow, BASE_NOW)).toBeNull();
  });

  it('возвращает null для даты в прошлом', () => {
    const oneMsAgo = new Date(BASE_NOW - 1).toISOString();
    expect(formatCodeRemainingTime(oneMsAgo, BASE_NOW)).toBeNull();

    const fiveMinAgo = new Date(BASE_NOW - 5 * 60 * 1000).toISOString();
    expect(formatCodeRemainingTime(fiveMinAgo, BASE_NOW)).toBeNull();
  });

  it('возвращает null для некорректной строки даты', () => {
    expect(formatCodeRemainingTime('', BASE_NOW)).toBeNull();
    expect(formatCodeRemainingTime('not-a-date', BASE_NOW)).toBeNull();
    expect(formatCodeRemainingTime('2026-99-99T00:00:00Z', BASE_NOW)).toBeNull();
  });
});
