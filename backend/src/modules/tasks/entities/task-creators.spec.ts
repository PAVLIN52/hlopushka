import { Priority, Stage, TaskType } from '@hlopushka/shared';

import { ColorTaskCreator } from './color-task.creator';
import { ColorTask } from './color-task.entity';
import { EditingTaskCreator } from './editing-task.creator';
import { EditingTask } from './editing-task.entity';
import { GraphicsTaskCreator } from './graphics-task.creator';
import { GraphicsTask } from './graphics-task.entity';
import { OtherTaskCreator } from './other-task.creator';
import { OtherTask } from './other-task.entity';
import { ShootingTaskCreator } from './shooting-task.creator';
import { ShootingTask } from './shooting-task.entity';
import { SoundTaskCreator } from './sound-task.creator';
import { SoundTask } from './sound-task.entity';

describe('Создатели задач', () => {
  const now = new Date('2026-12-04T12:00:00Z');
  const data = {
    id: 'task',
    projectId: 'project',
    title: 'Видеоролик',
    description: null,
    rank: 'a0',
    priority: Priority.MEDIUM,
    assigneeId: null,
    assignee: null,
    deadline: new Date('2026-12-04T11:00:00Z'),
    authorId: 'author',
    version: 0,
    createdAt: now,
    updatedAt: now,
  };

  it.each([
    [TaskType.SHOOTING, new ShootingTaskCreator(), ShootingTask, Stage.PREPRODUCTION],
    [TaskType.EDITING, new EditingTaskCreator(), EditingTask, Stage.EDITING],
    [TaskType.COLOR, new ColorTaskCreator(), ColorTask, Stage.COLOR],
    [TaskType.SOUND, new SoundTaskCreator(), SoundTask, Stage.SOUND],
    [TaskType.GRAPHICS, new GraphicsTaskCreator(), GraphicsTask, Stage.PREPRODUCTION],
    [TaskType.OTHER, new OtherTaskCreator(), OtherTask, Stage.PREPRODUCTION],
  ] as const)(
    'создаёт задачу типа %s на нужном этапе и учитывает явно выбранный этап',
    (type, creator, entity, stage) => {
      const task = creator.create({ ...data, type });
      expect(task).toBeInstanceOf(entity);
      expect(task.type).toBe(type);
      expect(task.stage).toBe(stage);
      expect(task.isOverdue(now)).toBe(true);

      const delivered = creator.create({ ...data, type, stage: Stage.DELIVERY });
      expect(delivered.stage).toBe(Stage.DELIVERY);
      expect(delivered.isOverdue(now)).toBe(false);
    },
  );

  it('не считает просроченной задачу без срока или со сроком, равным текущему времени', () => {
    const creator = new OtherTaskCreator();
    expect(creator.create({ ...data, type: TaskType.OTHER, deadline: null }).isOverdue(now)).toBe(
      false,
    );
    expect(creator.create({ ...data, type: TaskType.OTHER, deadline: now }).isOverdue(now)).toBe(
      false,
    );
  });
});
