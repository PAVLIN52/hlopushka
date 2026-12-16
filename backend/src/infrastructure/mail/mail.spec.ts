import { Test } from '@nestjs/testing';
import nodemailer, { SendMailOptions } from 'nodemailer';

import { ValidationException } from '@/core/exceptions';
import { AppLogger, LogLevel } from '@/core/patterns/singleton';

import { APP_CONFIG, AppConfig, ISmtpConfig, loadConfig } from '@/config/app.config';

import {
  CALENDAR_INVITE_SENDER,
  ICalendarInviteEmail,
  ICalendarInviteSender,
} from './calendar-invite-sender.interface';
import { MailModule } from './mail.module';
import { NoopCalendarInviteSender } from './noop-calendar-invite.sender';
import {
  MAX_RECIPIENTS,
  SMTP_CONNECTION_TIMEOUT_MS,
  SMTP_GREETING_TIMEOUT_MS,
  SMTP_SOCKET_TIMEOUT_MS,
  SmtpCalendarInviteSender,
} from './smtp-calendar-invite.sender';

const VALID_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: 'postgresql://hlopushka:hlopushka@localhost:5432/hlopushka',
  JWT_ACCESS_SECRET: 'access-secret-for-unit-tests-0123456789',
  JWT_REFRESH_SECRET: 'refresh-secret-for-unit-tests-0123456789',
};

const SAMPLE_EMAIL: ICalendarInviteEmail = {
  to: [
    { name: 'Аня Операторова', email: 'anya@hlopushka.local' },
    { name: 'Боря Монтажов', email: 'borya@hlopushka.local' },
  ],
  subject: 'Смена: Съёмка сцены 1',
  text: 'Назначена новая съёмочная смена.',
  method: 'REQUEST',
  icsContent: 'BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nEND:VCALENDAR',
};

type NodemailerTransport = ReturnType<typeof nodemailer.createTransport>;

interface IMockTransport {
  sendMail: jest.Mock<Promise<unknown>, [SendMailOptions]>;
  close: jest.Mock<void, []>;
}

function createMockTransport(): IMockTransport {
  return {
    sendMail: jest.fn<Promise<unknown>, [SendMailOptions]>().mockResolvedValue({}),
    close: jest.fn<void, []>(),
  };
}

describe('loadConfig (publicApiUrl и SMTP)', () => {
  it('возвращает smtp: null и publicApiUrl по умолчанию при отсутствии SMTP_HOST и APP_PUBLIC_API_URL', () => {
    const config = loadConfig({ ...VALID_ENV, PORT: '4500' });

    expect(config.port).toBe(4500);
    expect(config.publicApiUrl).toBe('http://localhost:4500/api');
    expect(config.smtp).toBeNull();
  });

  it('возвращает smtp: null, если SMTP_HOST состоит только из пробелов', () => {
    const config = loadConfig({ ...VALID_ENV, SMTP_HOST: '   ' });

    expect(config.smtp).toBeNull();
  });

  it('убирает завершающие слэши у APP_PUBLIC_API_URL', () => {
    const config = loadConfig({
      ...VALID_ENV,
      APP_PUBLIC_API_URL: 'https://studio.hlopushka.ru/api///',
    });

    expect(config.publicApiUrl).toBe('https://studio.hlopushka.ru/api');
  });

  it('заполняет smtp значениями по умолчанию при заданном SMTP_HOST', () => {
    const config = loadConfig({
      ...VALID_ENV,
      SMTP_HOST: 'smtp.example.com',
    });

    expect(config.smtp).toEqual({
      host: 'smtp.example.com',
      port: 587,
      secure: false,
      from: 'Хлопушка <noreply@hlopushka.local>',
    });
  });

  it('читает все поля SMTP при полной конфигурации', () => {
    const config = loadConfig({
      ...VALID_ENV,
      SMTP_HOST: 'smtp.mail.local',
      SMTP_PORT: '465',
      SMTP_SECURE: 'true',
      SMTP_USER: 'mailer@mail.local',
      SMTP_PASS: 'super-secret-pass',
      SMTP_FROM: 'Студия <studio@mail.local>',
    });

    expect(config.smtp).toEqual({
      host: 'smtp.mail.local',
      port: 465,
      secure: true,
      user: 'mailer@mail.local',
      pass: 'super-secret-pass',
      from: 'Студия <studio@mail.local>',
    });
  });

  it('выбрасывает ValidationException при некорректном SMTP_PORT', () => {
    expect(() =>
      loadConfig({
        ...VALID_ENV,
        SMTP_HOST: 'smtp.mail.local',
        SMTP_PORT: 'not-a-port',
      }),
    ).toThrow(ValidationException);
  });

  it('сохраняет проверку обязательных переменных окружения', () => {
    expect(() => loadConfig({ ...VALID_ENV, DATABASE_URL: '' })).toThrow(ValidationException);
    expect(() => loadConfig({ ...VALID_ENV, JWT_ACCESS_SECRET: 'short' })).toThrow(
      ValidationException,
    );
    expect(() => loadConfig({ ...VALID_ENV, JWT_REFRESH_SECRET: 'short' })).toThrow(
      ValidationException,
    );
  });
});

describe('NoopCalendarInviteSender', () => {
  const logs: Array<{ line: string; level: LogLevel }> = [];

  beforeEach(() => {
    logs.length = 0;
    AppLogger.getInstance().setSink((line, level) => logs.push({ line, level }));
  });

  afterEach(() => {
    AppLogger.getInstance().setSink(null);
  });

  it('логирует метод, тему и количество получателей для REQUEST и CANCEL', async () => {
    const sender = new NoopCalendarInviteSender();

    await sender.sendInvite(SAMPLE_EMAIL);
    await sender.sendInvite({ ...SAMPLE_EMAIL, method: 'CANCEL', to: [SAMPLE_EMAIL.to[0]!] });

    expect(logs).toHaveLength(2);
    expect(logs[0]?.level).toBe('LOG');
    expect(logs[0]?.line).toContain('[Mail]');
    expect(logs[0]?.line).toContain('REQUEST');
    expect(logs[0]?.line).toContain(SAMPLE_EMAIL.subject);
    expect(logs[0]?.line).toContain('2');

    expect(logs[1]?.line).toContain('CANCEL');
    expect(logs[1]?.line).toContain('1');

    expect(() => sender.onModuleDestroy()).not.toThrow();
  });

  it('не логирует ничего при пустом списке получателей', async () => {
    const sender = new NoopCalendarInviteSender();

    await sender.sendInvite({ ...SAMPLE_EMAIL, to: [] });

    expect(logs).toHaveLength(0);
  });

  it('удаляет управляющие символы и ANSI-последовательности из темы письма перед логированием', async () => {
    const sender = new NoopCalendarInviteSender();

    await sender.sendInvite({
      ...SAMPLE_EMAIL,
      subject: 'Смена\r\n[ERROR] Подделка\u001b[31mRED\u001b[0m\u0007',
    });

    expect(logs).toHaveLength(1);
    const line = logs[0]!.line;
    expect(line).not.toContain('\r');
    expect(line).not.toContain('\n');
    expect(line).not.toContain('\u001b');
    expect(line).not.toContain('\u0007');
    expect(line).toContain('Смена [ERROR] ПодделкаRED');
  });
});

describe('SmtpCalendarInviteSender', () => {
  const smtpConfig: ISmtpConfig = {
    host: 'smtp.test.local',
    port: 587,
    secure: false,
    user: 'bot@test.local',
    pass: 'very-secret-smtp-password',
    from: 'Хлопушка <noreply@hlopushka.local>',
  };

  let mockTransport: IMockTransport;
  let createTransportSpy: jest.SpyInstance;
  const logs: Array<{ line: string; level: LogLevel }> = [];

  beforeEach(() => {
    logs.length = 0;
    AppLogger.getInstance().setSink((line, level) => logs.push({ line, level }));
    mockTransport = createMockTransport();
    createTransportSpy = jest
      .spyOn(nodemailer, 'createTransport')
      .mockReturnValue(mockTransport as unknown as NodemailerTransport);
  });

  afterEach(() => {
    AppLogger.getInstance().setSink(null);
    jest.restoreAllMocks();
  });

  it('создаёт транспорт с параметрами SMTP и отправляет icalEvent каждому получателю', async () => {
    const sender = new SmtpCalendarInviteSender(smtpConfig);

    expect(createTransportSpy).toHaveBeenCalledWith({
      host: smtpConfig.host,
      port: smtpConfig.port,
      secure: smtpConfig.secure,
      requireTLS: true,
      connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
      greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
      socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
      auth: { user: smtpConfig.user, pass: smtpConfig.pass },
    });

    await sender.sendInvite(SAMPLE_EMAIL);

    expect(mockTransport.sendMail).toHaveBeenCalledTimes(2);
    expect(mockTransport.sendMail).toHaveBeenNthCalledWith(1, {
      from: smtpConfig.from,
      to: { name: 'Аня Операторова', address: 'anya@hlopushka.local' },
      subject: SAMPLE_EMAIL.subject,
      text: SAMPLE_EMAIL.text,
      icalEvent: {
        filename: 'invite.ics',
        method: 'REQUEST',
        content: SAMPLE_EMAIL.icsContent,
      },
    });
    expect(mockTransport.sendMail).toHaveBeenNthCalledWith(2, {
      from: smtpConfig.from,
      to: { name: 'Боря Монтажов', address: 'borya@hlopushka.local' },
      subject: SAMPLE_EMAIL.subject,
      text: SAMPLE_EMAIL.text,
      icalEvent: {
        filename: 'invite.ics',
        method: 'REQUEST',
        content: SAMPLE_EMAIL.icsContent,
      },
    });
  });

  it('не передаёт auth при отсутствии SMTP_USER', () => {
    const sender = new SmtpCalendarInviteSender({
      host: 'localhost',
      port: 1025,
      secure: false,
      from: smtpConfig.from,
    });

    expect(createTransportSpy).toHaveBeenCalledWith({
      host: 'localhost',
      port: 1025,
      secure: false,
      requireTLS: true,
      connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
      greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
      socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
    });
    sender.dispose();
  });

  it('устанавливает requireTLS: false при secure: true', () => {
    const sender = new SmtpCalendarInviteSender({
      host: 'smtp.secure.local',
      port: 465,
      secure: true,
      from: smtpConfig.from,
    });

    expect(createTransportSpy).toHaveBeenCalledWith({
      host: 'smtp.secure.local',
      port: 465,
      secure: true,
      requireTLS: false,
      connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
      greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
      socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
    });
    sender.dispose();
  });

  it('ограничивает число получателей в одном вызове до MAX_RECIPIENTS с предупреждением', async () => {
    const sender = new SmtpCalendarInviteSender(smtpConfig);
    const manyRecipients = Array.from({ length: MAX_RECIPIENTS + 12 }, (_, idx) => ({
      name: `Участник ${idx}`,
      email: `user-${idx}@hlopushka.local`,
    }));

    await sender.sendInvite({ ...SAMPLE_EMAIL, to: manyRecipients });

    expect(mockTransport.sendMail).toHaveBeenCalledTimes(MAX_RECIPIENTS);
    expect(logs.some((l) => l.level === 'WARN' && l.line.includes('Превышен лимит получателей'))).toBe(
      true,
    );
    sender.dispose();
  });

  it('применяет скользящее окно лимитов отправки (на получателя и глобально)', async () => {
    const sender = new SmtpCalendarInviteSender(smtpConfig, {
      windowMs: 60_000,
      globalLimit: 3,
      perRecipientLimit: 2,
    });

    await sender.sendInvite({
      ...SAMPLE_EMAIL,
      to: [
        { name: 'Аня', email: 'anya@hlopushka.local' },
        { name: 'Аня', email: 'anya@hlopushka.local' },
        { name: 'Аня', email: 'anya@hlopushka.local' },
        { name: 'Боря', email: 'borya@hlopushka.local' },
        { name: 'Вера', email: 'vera@hlopushka.local' },
      ],
    });

    // Аня получила 2 (3-й пропущен по perRecipientLimit), Боря получил 1 (итого 3 = globalLimit), Вера пропущена.
    expect(mockTransport.sendMail).toHaveBeenCalledTimes(3);
    expect(logs.some((l) => l.level === 'WARN' && l.line.includes('anya@hlopushka.local'))).toBe(true);
    expect(logs.some((l) => l.level === 'WARN' && l.line.includes('глобальный лимит'))).toBe(true);
    sender.dispose();
  });

  it('ничего не отправляет при пустом списке получателей', async () => {
    const sender = new SmtpCalendarInviteSender(smtpConfig);

    await sender.sendInvite({ ...SAMPLE_EMAIL, to: [] });

    expect(mockTransport.sendMail).not.toHaveBeenCalled();
  });

  it('продолжает отправку остальным получателям при сбое одного и не логирует пароль SMTP', async () => {
    mockTransport.sendMail
      .mockRejectedValueOnce(new Error('550 Mailbox unavailable'))
      .mockResolvedValueOnce({});

    const sender = new SmtpCalendarInviteSender(smtpConfig);

    await sender.sendInvite({ ...SAMPLE_EMAIL, method: 'CANCEL' });

    expect(mockTransport.sendMail).toHaveBeenCalledTimes(2);
    expect(logs).toHaveLength(1);
    expect(logs[0]?.level).toBe('ERROR');
    expect(logs[0]?.line).toContain('anya@hlopushka.local');
    expect(logs[0]?.line).toContain('CANCEL');
    expect(logs[0]?.line).not.toContain(smtpConfig.pass!);
  });

  it('закрывает транспорт в dispose() и onModuleDestroy() идемпотентно (принцип IV)', () => {
    const sender = new SmtpCalendarInviteSender(smtpConfig);

    sender.dispose();
    sender.onModuleDestroy();

    expect(mockTransport.close).toHaveBeenCalledTimes(1);
  });
});

describe('MailModule', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('подключает NoopCalendarInviteSender, если smtp === null', async () => {
    const config: AppConfig = loadConfig(VALID_ENV);
    const moduleRef = await Test.createTestingModule({
      imports: [MailModule],
    })
      .overrideProvider(APP_CONFIG)
      .useValue(config)
      .compile();

    const sender = moduleRef.get<ICalendarInviteSender>(CALENDAR_INVITE_SENDER);
    expect(sender).toBeInstanceOf(NoopCalendarInviteSender);

    await moduleRef.close();
  });

  it('подключает SmtpCalendarInviteSender при заданном smtp и закрывает транспорт в onModuleDestroy', async () => {
    const mockTransport = createMockTransport();
    jest
      .spyOn(nodemailer, 'createTransport')
      .mockReturnValue(mockTransport as unknown as NodemailerTransport);

    const config: AppConfig = loadConfig({
      ...VALID_ENV,
      SMTP_HOST: 'smtp.module.local',
    });

    const moduleRef = await Test.createTestingModule({
      imports: [MailModule],
    })
      .overrideProvider(APP_CONFIG)
      .useValue(config)
      .compile();

    const sender = moduleRef.get<ICalendarInviteSender>(CALENDAR_INVITE_SENDER);
    expect(sender).toBeInstanceOf(SmtpCalendarInviteSender);

    await moduleRef.close();
    expect(mockTransport.close).toHaveBeenCalledTimes(1);
  });
});
