import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { GracefulDrainService } from './graceful-drain.service';
import { InflightRequests } from './inflight-requests';
import { InflightRequestsInterceptor } from './inflight-requests.interceptor';

// Counts running HTTP handlers and drains them before MongoDB closes (#4193).
// The worker boots the same AppModule without HTTP, so its drain finds nothing
// running and returns at once.
@Global()
@Module({
  providers: [
    InflightRequests,
    GracefulDrainService,
    { provide: APP_INTERCEPTOR, useClass: InflightRequestsInterceptor },
  ],
  exports: [InflightRequests],
})
export class ShutdownModule {}
