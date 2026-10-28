import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { defer, finalize, Observable } from 'rxjs';
import { InflightRequests } from './inflight-requests';

// Counts each HTTP handler from the moment the response subscribes to it until
// it completes, errors or is unsubscribed (#4193). Nest cancels an Observable
// handler when the client disconnects (router-execution-context.js: takeUntil),
// so finalize ends its count then. A promise handler is never unsubscribed, so
// it is counted until it settles.
@Injectable()
export class InflightRequestsInterceptor implements NestInterceptor {
  constructor(private readonly inflight: InflightRequests) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }
    // begin() runs on subscribe, so a response that is never subscribed cannot
    // leave the count stuck above zero.
    return defer(() => {
      const end = this.inflight.begin();
      return next.handle().pipe(finalize(end));
    });
  }
}
