import { Global, Module } from '@nestjs/common';

import { BoardEventBus } from '@/core/patterns/observer';

@Global()
@Module({
  providers: [BoardEventBus],
  exports: [BoardEventBus],
})
export class BoardEventBusModule {}
