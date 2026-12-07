/**
 * Перечисления предметной области (data-model.md → «Перечисления»).
 * Используются и бэкендом, и фронтендом.
 */

/** Роль в студии (FR-011): руководитель управляет студией, проектами и задачами. */
export enum StudioRole {
  /** Руководитель студии. */
  HEAD = 'HEAD',
  /** Сотрудник студии. */
  MEMBER = 'MEMBER',
}

/** Этап производства (колонка доски). Порядок значим. */
export enum Stage {
  PREPRODUCTION = 'PREPRODUCTION',
  SHOOTING = 'SHOOTING',
  EDITING = 'EDITING',
  COLOR = 'COLOR',
  SOUND = 'SOUND',
  DELIVERY = 'DELIVERY',
}

/** Этапы в порядке следования на доске. */
export const STAGE_ORDER: readonly Stage[] = [
  Stage.PREPRODUCTION,
  Stage.SHOOTING,
  Stage.EDITING,
  Stage.COLOR,
  Stage.SOUND,
  Stage.DELIVERY,
];

/** Русские названия этапов для сообщений и интерфейса. */
export const STAGE_LABELS: Readonly<Record<Stage, string>> = {
  [Stage.PREPRODUCTION]: 'Препродакшн',
  [Stage.SHOOTING]: 'Съёмка',
  [Stage.EDITING]: 'Монтаж',
  [Stage.COLOR]: 'Цвет',
  [Stage.SOUND]: 'Звук',
  [Stage.DELIVERY]: 'Сдача',
};

/** Тип задачи. */
export enum TaskType {
  SHOOTING = 'SHOOTING',
  EDITING = 'EDITING',
  COLOR = 'COLOR',
  SOUND = 'SOUND',
  GRAPHICS = 'GRAPHICS',
  OTHER = 'OTHER',
}

/** Приоритет задачи. */
export enum Priority {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
  CRITICAL = 'CRITICAL',
}

/**
 * Действия, на которые проверяются права (FR-011).
 * Матрица «роль в студии → действие» живёт на бэкенде в `ProjectPermissions`.
 */
export enum ProjectAction {
  /** Смотреть студию, проект, доску и участников. */
  VIEW = 'VIEW',
  /** Перемещать задачи, отменять и повторять перемещения. */
  MOVE_TASKS = 'MOVE_TASKS',
  /** Создавать, редактировать и удалять задачи, назначать исполнителя. */
  MANAGE_TASKS = 'MANAGE_TASKS',
  /** Управлять студией, проектами и участниками. */
  MANAGE = 'MANAGE',
}

/** Статус ответа участника на приглашение в смену/событие календаря. */
export enum RsvpStatus {
  PENDING = 'PENDING',
  ACCEPTED = 'ACCEPTED',
  DECLINED = 'DECLINED',
}

/** Русские подписи статусов RSVP для интерфейса. */
export const RSVP_STATUS_LABELS: Readonly<Record<RsvpStatus, string>> = {
  [RsvpStatus.PENDING]: 'Ожидает ответа',
  [RsvpStatus.ACCEPTED]: 'Пойду',
  [RsvpStatus.DECLINED]: 'Не смогу',
};
