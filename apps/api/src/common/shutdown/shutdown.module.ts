import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { GracefulDrainService } from './graceful-drain.service';
import { InflightRequests } from './inflight-requests';
import { InflightRequestsInterceptor } from './inflight-requests.interceptor';

// Counts running HTTP handlers (#4193). main.ts drains them from the HTTP
// adapter's beforeClose(), before the destroy hooks. The worker has no HTTP
// adapter, so the drain never runs there.
@Module({
  providers: [
    InflightRequests,
    GracefulDrainService,
    { provide: APP_INTERCEPTOR, useClass: InflightRequestsInterceptor },
  ],
  exports: [InflightRequests, GracefulDrainService],
})
export class ShutdownModule {}
