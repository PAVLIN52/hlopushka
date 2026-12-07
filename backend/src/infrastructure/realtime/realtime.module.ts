import { Module } from '@nestjs/common';

import { AuditLogObserver } from '@/infrastructure/logger/audit-log.observer';

import { ProjectsModule } from '@/modules/projects/projects.module';

import { BoardEventBusModule } from './board-event-bus.module';
import { BoardGateway } from './board.gateway';
import { SocketBoardObserver } from './socket-board.observer';

@Module({
  imports: [BoardEventBusModule, ProjectsModule],
  providers: [BoardGateway, SocketBoardObserver, AuditLogObserver],
})
export class RealtimeModule {}
