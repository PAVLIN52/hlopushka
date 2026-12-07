import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

import type { BoardEvent } from '@hlopushka/shared';

import { BoardEventBus, IObserver } from '@/core/patterns/observer';

import { BoardGateway } from './board.gateway';

@Injectable()
export class SocketBoardObserver implements IObserver<BoardEvent>, OnModuleInit, OnModuleDestroy {
  constructor(
    private readonly events: BoardEventBus,
    private readonly gateway: BoardGateway,
  ) {}

  public onModuleInit(): void {
    this.events.subscribe(this);
  }

  public onModuleDestroy(): void {
    this.events.unsubscribe(this);
  }

  public update(event: BoardEvent): Promise<void> {
    return this.gateway.publish(event);
  }
}
