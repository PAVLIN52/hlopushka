import { Stage } from '@hlopushka/shared';

import { ErrorCodes, NotFoundException } from '@/core/exceptions';

import { AppConfig } from '@/config/app.config';

import {
  CalendarRepository,
  ICalendarFeedData,
  ICalendarFeedUser,
} from './calendar.repository';
import { CalendarService } from './calendar.service';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const USER_NAME = 'Анна Смирнова';
const USER_EMAIL = 'anna@studio.ru';
const HEX_64_PATTERN = /^[0-9a-f]{64}$/;

/** Снимает RFC 5545 line folding (`\r\n `) для удобной проверки логических строк в тестах. */
function unfoldIcs(ics: string): string {
  return ics.replace(/\r\n[ \t]/g, '');
}

function createConfig(publicApiUrl = 'https://app.hlopushka.ru/api'): AppConfig {
  return {
    port: 4000,
    databaseUrl: 'postgresql://localhost:5432/hlopushka',
    jwtAccessSecret: 'a'.repeat(32),
    jwtRefreshSecret: 'b'.repeat(32),
    frontendOrigin: 'http://localhost:3000',
    publicApiUrl,
    smtp: null,
    encryptionKey: 'test-encryption-key-0123456789abcdef',
    storageMaxUploadBytes: 50 * 1024 * 1024,
    storageMaxResumableUploadBytes: 10240 * 1024 * 1024,
    googleDrive: null,
    telegram: null,
    gemini: null,
    geminiBaseUrl: 'https://generativelanguage.googleapis.com',
    geminiAllowServerFallback: false,
    isProduction: false,
  };
}

/** Репозиторий в памяти для юнит-тестов `CalendarService` без БД. */
class FakeCalendarRepository {
  public readonly tokens = new Map<string, string>();
  public readonly users = new Map<string, ICalendarFeedUser>();
  public readonly feedData = new Map<string, ICalendarFeedData>();
  public setIfNullCalls = 0;
  public rotateCalls = 0;
  public findByTokenCalls = 0;

  public async findUserToken(userId: string): Promise<string | null> {
    return this.tokens.get(userId) ?? null;
  }

  public async setUserTokenIfNull(userId: string, token: string): Promise<string> {
    this.setIfNullCalls += 1;
    const existing = this.tokens.get(userId);
    if (existing) {
      return existing;
    }
    this.tokens.set(userId, token);
    return token;
  }

  public async rotateUserToken(userId: string, token: string): Promise<string> {
    this.rotateCalls += 1;
    this.tokens.set(userId, token);
    return token;
  }

  public async findUserByCalendarToken(token: string): Promise<ICalendarFeedUser | null> {
    this.findByTokenCalls += 1;
    for (const [userId, savedToken] of this.tokens.entries()) {
      if (savedToken === token) {
        return this.users.get(userId) ?? null;
      }
    }
    return null;
  }

  public async findFeedDataForUser(userId: string): Promise<ICalendarFeedData> {
    return this.feedData.get(userId) ?? { events: [], tasks: [] };
  }
}

describe('CalendarService — персональная webcal://-подписка и .ics-фид (US4)', () => {
  let repo: FakeCalendarRepository;
  let service: CalendarService;

  beforeEach(() => {
    repo = new FakeCalendarRepository();
    repo.users.set(USER_ID, { id: USER_ID, name: USER_NAME, email: USER_EMAIL });
    service = new CalendarService(repo as unknown as CalendarRepository, createConfig());
  });

  describe('getSubscription', () => {
    it('лениво генерирует 64-hex токен (256 бит) и формирует https:// и webcal:// URL', async () => {
      const sub = await service.getSubscription(USER_ID);
      const savedToken = repo.tokens.get(USER_ID);

      expect(savedToken).toBeDefined();
      expect(savedToken).toMatch(HEX_64_PATTERN);
      expect(repo.setIfNullCalls).toBe(1);
      expect(sub).toEqual({
        feedUrl: `https://app.hlopushka.ru/api/calendar/${savedToken}.ics`,
        webcalUrl: `webcal://app.hlopushka.ru/api/calendar/${savedToken}.ics`,
        googleCalendarUrl: `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(
          `webcal://app.hlopushka.ru/api/calendar/${savedToken}.ics`,
        )}`,
      });
    });

    it('возвращает существующий токен без повторной записи', async () => {
      const existing = 'a'.repeat(64);
      repo.tokens.set(USER_ID, existing);

      const sub = await service.getSubscription(USER_ID);

      expect(repo.setIfNullCalls).toBe(0);
      expect(sub).toEqual({
        feedUrl: `https://app.hlopushka.ru/api/calendar/${existing}.ics`,
        webcalUrl: `webcal://app.hlopushka.ru/api/calendar/${existing}.ics`,
        googleCalendarUrl: `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(
          `webcal://app.hlopushka.ru/api/calendar/${existing}.ics`,
        )}`,
      });
    });

    it('корректно преобразует http:// publicApiUrl в webcal://', async () => {
      const httpService = new CalendarService(
        repo as unknown as CalendarRepository,
        createConfig('http://localhost:4000/api'),
      );
      const token = 'b'.repeat(64);
      repo.tokens.set(USER_ID, token);

      const sub = await httpService.getSubscription(USER_ID);

      expect(sub).toEqual({
        feedUrl: `http://localhost:4000/api/calendar/${token}.ics`,
        webcalUrl: `webcal://localhost:4000/api/calendar/${token}.ics`,
        googleCalendarUrl: `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(
          `webcal://localhost:4000/api/calendar/${token}.ics`,
        )}`,
      });
    });
  });

  describe('rotateSubscription', () => {
    it('перевыпускает 64-hex токен и инвалидирует старую ссылку', async () => {
      const first = await service.getSubscription(USER_ID);
      const oldToken = repo.tokens.get(USER_ID) as string;

      const rotated = await service.rotateSubscription(USER_ID);
      const newToken = repo.tokens.get(USER_ID) as string;

      expect(repo.rotateCalls).toBe(1);
      expect(newToken).toMatch(HEX_64_PATTERN);
      expect(newToken).not.toBe(oldToken);
      expect(rotated.feedUrl).not.toBe(first.feedUrl);
      expect(rotated.webcalUrl).toBe(`webcal://app.hlopushka.ru/api/calendar/${newToken}.ics`);

      await expect(service.buildUserFeedIcs(`${oldToken}.ics`)).rejects.toMatchObject({
        code: ErrorCodes.CALENDAR_TOKEN_INVALID,
      });
    });
  });

  describe('buildUserFeedIcs', () => {
    it.each([
      ['без расширения .ics', 'a'.repeat(64)],
      ['неверное расширение', `${'a'.repeat(64)}.txt`],
      ['слишком короткий токен', `${'a'.repeat(63)}.ics`],
      ['слишком длинный токен', `${'a'.repeat(65)}.ics`],
      ['не-hex символы', `${'g'.repeat(64)}.ics`],
      ['пустой токен', '.ics'],
    ])('невалидный формат (%s) → NotFoundException CALENDAR_TOKEN_INVALID', async (_label, tokenFile) => {
      const act = service.buildUserFeedIcs(tokenFile);

      await expect(act).rejects.toBeInstanceOf(NotFoundException);
      await expect(act).rejects.toMatchObject({
        code: ErrorCodes.CALENDAR_TOKEN_INVALID,
        value: tokenFile,
      });
      expect(repo.findByTokenCalls).toBe(0);
    });

    it('несуществующий валидный 64-hex токен → NotFoundException CALENDAR_TOKEN_INVALID', async () => {
      const unknownToken = 'f'.repeat(64);
      const act = service.buildUserFeedIcs(`${unknownToken}.ics`);

      await expect(act).rejects.toBeInstanceOf(NotFoundException);
      await expect(act).rejects.toMatchObject({
        code: ErrorCodes.CALENDAR_TOKEN_INVALID,
        value: unknownToken,
      });
      expect(repo.findByTokenCalls).toBe(1);
    });

    it('генерирует валидный RFC 5545 .ics со сменами и дедлайнами задач', async () => {
      const token = 'c'.repeat(64);
      repo.tokens.set(USER_ID, token);
      repo.feedData.set(USER_ID, {
        events: [
          {
            id: 'evt-1',
            title: 'Ночная съёмка',
            description: 'Павильон 2, свет выставлен',
            location: 'Мосфильм, пав. 2',
            startAt: new Date('2026-12-10T18:00:00.000Z'),
            endAt: new Date('2026-12-10T23:00:00.000Z'),
            allDay: false,
            sequence: 2,
            project: { id: 'proj-1', title: 'Реклама кофе' },
          },
          {
            id: 'evt-2',
            title: 'Выезд на натуру',
            description: null,
            location: null,
            startAt: new Date('2026-12-12T00:00:00.000Z'),
            endAt: new Date('2026-12-12T00:00:00.000Z'),
            allDay: true,
            sequence: 0,
            project: { id: 'proj-2', title: 'Клип' },
          },
        ],
        tasks: [
          {
            id: 'task-1',
            title: 'Черновой монтаж',
            description: 'Собрать первую сборку по раскадровке',
            stage: Stage.IN_PROGRESS,
            deadline: new Date('2026-12-11T15:00:00.000Z'),
            version: 3,
            project: { id: 'proj-1', title: 'Реклама кофе' },
          },
          {
            id: 'task-2',
            title: 'Финальный рендер',
            description: null,
            stage: Stage.DONE,
            deadline: new Date('2026-12-15T12:00:00.000Z'),
            version: 1,
            project: { id: 'proj-2', title: 'Клип' },
          },
        ],
      });

      const ics = await service.buildUserFeedIcs(`${token}.ics`);

      // RFC 5545 требует CRLF.
      expect(ics.endsWith('\r\n')).toBe(true);
      expect(ics.replace(/\r\n/g, '')).not.toContain('\n');

      const unfolded = unfoldIcs(ics);
      const lines = unfolded.split('\r\n');

      expect(lines).toContain('BEGIN:VCALENDAR');
      expect(lines).toContain('VERSION:2.0');
      expect(lines).toContain('PRODID:-//Hlopushka//Calendar 1.0//RU');
      expect(lines).toContain('METHOD:PUBLISH');
      expect(lines).toContain(`X-WR-CALNAME:Хлопушка — ${USER_NAME}`);
      expect(lines).toContain('END:VCALENDAR');

      // Смена со временем
      expect(lines).toContain('UID:event-evt-1@hlopushka');
      expect(lines).toContain('SUMMARY:[Реклама кофе] Ночная съёмка');
      expect(lines).toContain('DESCRIPTION:Павильон 2\\, свет выставлен');
      expect(lines).toContain('LOCATION:Мосфильм\\, пав. 2');
      expect(lines).toContain('DTSTART:20261210T180000Z');
      expect(lines).toContain('DTEND:20261210T230000Z');
      expect(lines).toContain('SEQUENCE:2');

      // Смена на весь день
      expect(lines).toContain('UID:event-evt-2@hlopushka');
      expect(lines).toContain('SUMMARY:[Клип] Выезд на натуру');
      expect(lines).toContain('DTSTART;VALUE=DATE:20261212');
      expect(lines).toContain('DTEND;VALUE=DATE:20261213');

      // Дедлайн задачи с описанием (+30 минут)
      expect(lines).toContain('UID:task-task-1@hlopushka');
      expect(lines).toContain('SUMMARY:[Дедлайн · Реклама кофе] Черновой монтаж');
      expect(lines).toContain(
        'DESCRIPTION:Проект: Реклама кофе\\nЭтап: В процессе\\n\\nСобрать первую сборку по раскадровке',
      );
      expect(lines).toContain('DTSTART:20261211T150000Z');
      expect(lines).toContain('DTEND:20261211T153000Z');
      expect(lines).toContain('SEQUENCE:3');

      // Дедлайн задачи без описания
      expect(lines).toContain('UID:task-task-2@hlopushka');
      expect(lines).toContain('SUMMARY:[Дедлайн · Клип] Финальный рендер');
      expect(lines).toContain('DESCRIPTION:Проект: Клип\\nЭтап: Готово');
      expect(lines).toContain('DTSTART:20261215T120000Z');
      expect(lines).toContain('DTEND:20261215T123000Z');

      // Хронологический порядок из CalendarEventIterator: evt-1 (10 дек) → task-1 (11 дек) → evt-2 (12 дек) → task-2 (15 дек)
      const uidOrder = lines.filter((line) => line.startsWith('UID:'));
      expect(uidOrder).toEqual([
        'UID:event-evt-1@hlopushka',
        'UID:task-task-1@hlopushka',
        'UID:event-evt-2@hlopushka',
        'UID:task-task-2@hlopushka',
      ]);
    });

    it('возвращает валидный пустой календарь, если у пользователя нет смен и дедлайнов', async () => {
      const token = 'd'.repeat(64);
      repo.tokens.set(USER_ID, token);

      const ics = await service.buildUserFeedIcs(`${token}.ics`);
      const unfolded = unfoldIcs(ics);

      expect(unfolded).toContain('BEGIN:VCALENDAR\r\n');
      expect(unfolded).toContain('METHOD:PUBLISH\r\n');
      expect(unfolded).not.toContain('BEGIN:VEVENT');
      expect(unfolded).toContain('END:VCALENDAR\r\n');
    });

    it('нормализует переносы строк в имени пользователя и названиях без падения генерации фида', async () => {
      const token = 'e'.repeat(64);
      repo.tokens.set(USER_ID, token);
      repo.users.set(USER_ID, { id: USER_ID, name: 'Анна\r\nX-EVIL:1', email: USER_EMAIL });
      repo.feedData.set(USER_ID, {
        events: [
          {
            id: 'evt-crlf',
            title: 'Смена\r\nATTENDEE:mailto:evil@example.com',
            description: 'Описание',
            location: 'Павильон\nX-LOC:1',
            startAt: new Date('2026-12-10T10:00:00.000Z'),
            endAt: new Date('2026-12-10T12:00:00.000Z'),
            allDay: false,
            sequence: 0,
            project: { id: 'proj-1', title: 'Клип\r\n2' },
          },
        ],
        tasks: [
          {
            id: 'task-crlf',
            title: 'Монтаж\nфинал',
            description: null,
            stage: Stage.IN_PROGRESS,
            deadline: new Date('2026-12-11T15:00:00.000Z'),
            version: 1,
            project: { id: 'proj-1', title: 'Клип\r\n2' },
          },
        ],
      });

      const ics = await service.buildUserFeedIcs(`${token}.ics`);
      const lines = unfoldIcs(ics).split('\r\n');

      expect(lines).toContain('X-WR-CALNAME:Хлопушка — Анна X-EVIL:1');
      expect(lines).toContain('SUMMARY:[Клип 2] Смена ATTENDEE:mailto:evil@example.com');
      expect(lines).toContain('LOCATION:Павильон X-LOC:1');
      expect(lines).toContain('SUMMARY:[Дедлайн · Клип 2] Монтаж финал');
      expect(lines).not.toContain('X-EVIL:1');
      expect(lines).not.toContain('ATTENDEE:mailto:evil@example.com');
    });
  });
});
