import { Type, ValidationError, ValidationPipe } from '@nestjs/common';

import { ErrorCode, ErrorCodes, ValidationException } from '@/core/exceptions';

/** Поле с ошибкой валидации — элемент `value` в ответе с кодом `VALIDATION`. */
export interface FieldError {
  field: string;
  messages: string[];
}

/** Встроенные сообщения class-validator на английском — переводим те, что видит пользователь. */
function translate(rule: string, text: string, field: string): string {
  if (rule === 'whitelistValidation') return `Лишнее поле «${field}»`;
  return text;
}

/** Разворачивает вложенные ошибки class-validator в плоский список полей. */
function flatten(errors: ValidationError[], parent = ''): FieldError[] {
  return errors.flatMap((error) => {
    const field = parent ? `${parent}.${error.property}` : error.property;
    const own = error.constraints
      ? [{ field, messages: Object.entries(error.constraints).map(([rule, text]) => translate(rule, text, field)) }]
      : [];
    return [...own, ...flatten(error.children ?? [], field)];
  });
}

/**
 * Общая валидация DTO с запретом лишних полей и преобразованием ошибок в `ValidationException`.
 * Маршрут может явно задать класс DTO и код ошибки.
 */
export function createValidationPipe(
  code: ErrorCode = ErrorCodes.VALIDATION,
  expectedType?: Type<unknown>,
): ValidationPipe {
  return new ValidationPipe({
    expectedType,
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    exceptionFactory: (errors) => {
      const fields = flatten(errors);
      const first = fields[0]?.messages[0] ?? 'Некорректные данные';
      return new ValidationException(first, fields, code);
    },
  });
}
