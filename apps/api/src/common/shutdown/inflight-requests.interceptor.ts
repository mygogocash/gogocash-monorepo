import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { InflightRequests } from './inflight-requests';

// Counts each HTTP handler from the moment it starts until its promise settles
// (#4193). The count follows the handler, not the response subscription: Nest
// tears down a handler's output on client disconnect only when the handler
// itself returned an Observable, so an async handler keeps running after a
// client abort. An early unsubscribe must therefore not end the count.
@Injectable()
export class InflightRequestsInterceptor implements NestInterceptor {
  constructor(private readonly inflight: InflightRequests) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }
    return new Observable((subscriber) => {
      const end = this.inflight.begin();
      next.handle().subscribe({
        next: (value) => subscriber.next(value),
        error: (error: unknown) => {
          end();
          subscriber.error(error);
        },
        complete: () => {
          end();
          subscriber.complete();
        },
      });
      // No teardown on purpose. Returning the inner subscription here would
      // cancel it on an early unsubscribe, so complete would never run and the
      // count would never end.
    });
  }
}
