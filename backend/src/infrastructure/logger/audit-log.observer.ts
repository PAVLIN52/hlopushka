import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

import type { BoardEvent } from '@hlopushka/shared';

import { BoardEventBus, IObserver } from '@/core/patterns/observer';
import { AppLogger } from '@/core/patterns/singleton';

@Injectable()
export class AuditLogObserver implements IObserver<BoardEvent>, OnModuleInit, OnModuleDestroy {
  private readonly logger = AppLogger.getInstance();

  constructor(private readonly events: BoardEventBus) {}

  public onModuleInit(): void {
    this.events.subscribe(this);
  }

  public onModuleDestroy(): void {
    this.events.unsubscribe(this);
  }

  public update({ type, projectId, actorId, occurredAt }: BoardEvent): void {
    this.logger.log(
      JSON.stringify({ type, projectId, actorId, occurredAt }),
      AuditLogObserver.name,
    );
  }
}
