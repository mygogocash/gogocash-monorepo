import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';

const DEFAULT_WORKER_HEALTH_PORT = 8080;

/**
 * Determine whether the worker process should expose a minimal `/health`
 * endpoint for container readiness probes (Cloudflare Containers injects
 * `CLOUDFLARE_APPLICATION_ID`; local tests may set `WORKER_HEALTH_PORT`).
 * Returns `null` on Railway so Railway's HTTP-less `gogocash-worker` keeps
 * identical behavior.
 */
export function resolveWorkerHealthPort(
  env: NodeJS.ProcessEnv = process.env,
): number | null {
  const explicit = env.WORKER_HEALTH_PORT?.trim();
  const isCloudflareContainer = Boolean(env.CLOUDFLARE_APPLICATION_ID?.trim());
  const raw =
    explicit || (isCloudflareContainer ? env.PORT?.trim() : undefined);

  if (!raw) {
    return isCloudflareContainer ? DEFAULT_WORKER_HEALTH_PORT : null;
  }

  if (!/^[0-9]+$/.test(raw)) {
    return isCloudflareContainer ? DEFAULT_WORKER_HEALTH_PORT : null;
  }

  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 65535) {
    return isCloudflareContainer ? DEFAULT_WORKER_HEALTH_PORT : null;
  }
  return parsed;
}

/**
 * Minimal HTTP health listener for `dist/worker` on Cloudflare Containers.
 * Answers only `GET /health` with `200 {"status":"ok","role":"worker"}` and
 * returns `404` on every other path or method.
 */
export async function startWorkerHealthServer(
  port: number,
  host = '0.0.0.0',
): Promise<Server> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const pathname = (req.url ?? '/').split('?')[0];
    if (req.method === 'GET' && pathname === '/health') {
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end('{"status":"ok","role":"worker"}');
      return;
    }
    res.writeHead(404, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end('{"error":"not_found"}');
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  return server;
}
