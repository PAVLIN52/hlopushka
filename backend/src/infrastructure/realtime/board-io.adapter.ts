import type { IncomingMessage } from 'node:http';

import { INestApplication } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { ServerOptions } from 'socket.io';

export class BoardIoAdapter extends IoAdapter {
  constructor(
    app: INestApplication,
    private readonly frontendOrigin: string,
  ) {
    super(app);
  }

  public override createIOServer(port: number | undefined, options?: ServerOptions) {
    return super.createIOServer(port, {
      ...options,
      cors: { origin: this.frontendOrigin, credentials: true },
      allowRequest: (
        request: IncomingMessage,
        callback: (error: string | null, allowed: boolean) => void,
      ) => {
        const { origin } = request.headers;
        callback(null, !origin || origin === this.frontendOrigin);
      },
    });
  }
}
