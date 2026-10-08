import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, tap } from 'rxjs';

import { readShadowReadMode } from './config';
import { compareShadowResponses, type ShadowDiff } from './diff';

/**
 * Port for the Postgres (or other) shadow read. Product Nest must not import
 * `pg` (decision 17); a migration workspace supplies the adapter when the
 * founder turns `DB_SHADOW=postgres` on. Unset, this interceptor never calls
 * the port.
 */
export interface ShadowBackend {
  read(input: {
    readonly op: string;
    readonly path: string;
    readonly query: Readonly<Record<string, unknown>>;
  }): Promise<{
    readonly body: unknown;
    readonly appliedLagMs: number;
  }>;
}

export type ShadowDiffSink = (diff: ShadowDiff) => void;

/**
 * Safe-GET shadow interceptor. OFF by default. When on and a backend is
 * injected, it runs the primary handler, then a side-effect-free shadow read,
 * and emits value-free diffs. Failures on the shadow side never fail the
 * customer response.
 */
@Injectable()
export class ShadowReadInterceptor implements NestInterceptor {
  constructor(
    private readonly backend: ShadowBackend | null = null,
    private readonly sink: ShadowDiffSink = () => undefined,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly maxLagMs: number = 5_000,
    private readonly waivedByOp: ReadonlyMap<
      string,
      ReadonlySet<string>
    > = new Map(),
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const mode = readShadowReadMode(this.env);
    if (!mode.enabled || !this.backend) return next.handle();

    const http = context.switchToHttp();
    const req = http.getRequest<{
      method?: string;
      path?: string;
      baseUrl?: string;
      route?: { path?: string };
      query?: Record<string, unknown>;
    }>();
    const method = (req.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') return next.handle();

    const path = `${req.baseUrl ?? ''}${req.route?.path ?? req.path ?? ''}`;
    const op = `${method} ${path}`;
    const query = req.query ?? {};
    const backend = this.backend;
    const waived = this.waivedByOp.get(op);

    return next.handle().pipe(
      tap({
        next: (primary) => {
          void backend
            .read({ op, path, query })
            .then((shadow) => {
              const diffs = compareShadowResponses({
                op,
                primary,
                shadow: shadow.body,
                lagMs: shadow.appliedLagMs,
                maxLagMs: this.maxLagMs,
                waivedPaths: waived,
              });
              for (const diff of diffs) this.sink(diff);
            })
            .catch(() => {
              // Shadow failures must not surface to the customer.
            });
        },
      }),
    );
  }
}
