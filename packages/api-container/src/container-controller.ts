import type {
  DurableObjectContainer,
  DurableObjectState,
} from "cloudflare:workers";

import {
  API_CONTAINER_PORT,
  API_HEALTH_PATH,
  CONTAINER_COMMIT_HEADER,
  CONTAINER_IMAGE_KEY,
  CONTAINER_STATUS_PATH,
  ContainerEnvError,
  WORKER_CONTAINER_ENTRYPOINT,
  buildContainerEnv,
  computeContainerEnvFingerprint,
  normalizeImageDigest,
  normalizeWorkerCommit,
  parseContainerRole,
  parseInactivityTimeoutMs,
  parseInstanceType,
  parseReadyTimeoutMs,
  type WorkerEnv,
} from "./config.ts";

const HOP_BY_HOP_REQUEST_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
]);

export interface ControllerClock {
  now(): number;
  sleep(ms: number): Promise<void>;
  setTimer?(ms: number, onFire: () => void): () => void;
}

const DEFAULT_CLOCK: Required<ControllerClock> = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  setTimer: (ms, onFire) => {
    const id = setTimeout(onFire, ms);
    return () => clearTimeout(id);
  },
};

export interface ControllerOptions {
  clock?: ControllerClock;
  retryGapMs?: number;
}

function jsonResponse(
  status: number,
  body: Record<string, unknown>,
  workerCommit: string | null,
): Response {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  if (workerCommit) {
    headers.set(CONTAINER_COMMIT_HEADER, workerCommit);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function stampCommitHeader(
  response: Response,
  workerCommit: string | null,
): Response {
  if (!workerCommit) return response;
  // WebSocket 101 upgrades must be returned untouched.
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  headers.set(CONTAINER_COMMIT_HEADER, workerCommit);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function buildForwardedHeaders(request: Request, incomingUrl: URL): Headers {
  const out = new Headers();
  const connectionTokens = new Set(
    (request.headers.get("connection") ?? "")
      .split(",")
      .map((token) => token.trim().toLowerCase())
      .filter(Boolean),
  );
  const isWebSocketUpgrade =
    request.headers.get("upgrade")?.toLowerCase() === "websocket";

  for (const [key, value] of request.headers.entries()) {
    const lower = key.toLowerCase();
    if (lower === "upgrade" && !isWebSocketUpgrade) continue;
    if (HOP_BY_HOP_REQUEST_HEADERS.has(lower)) continue;
    if (connectionTokens.has(lower) && !(isWebSocketUpgrade && lower === "upgrade")) {
      continue;
    }
    out.append(key, value);
  }

  if (isWebSocketUpgrade) {
    out.set("connection", "Upgrade");
  }

  out.set("x-forwarded-host", incomingUrl.host);
  out.set("x-forwarded-proto", incomingUrl.protocol.replace(/:$/, ""));

  const connectingIp = request.headers.get("cf-connecting-ip")?.trim();
  if (connectingIp) {
    const prior = request.headers.get("x-forwarded-for")?.trim();
    out.set("x-forwarded-for", prior ? `${prior}, ${connectingIp}` : connectingIp);
  }

  return out;
}

/**
 * Pure TypeScript lifecycle + HTTP forwarding controller for a single
 * Cloudflare Containers Durable Object instance.
 *
 * Kept free of top-level `cloudflare:workers` runtime imports so every boot,
 * readiness-retry, header, and error path can be unit-tested directly on Node.
 */
export class ApiContainerController {
  readonly #ctx: DurableObjectState;
  readonly #env: WorkerEnv;
  readonly #clock: ControllerClock;
  readonly #retryGapMs: number;

  #bootCount = 0;
  #lastStartedAt: string | null = null;
  #readyPromise: Promise<void> | null = null;
  #inactivityTimeoutApplied = false;
  #healthy = false;
  #appliedEnvFingerprint: string | null = null;

  constructor(
    ctx: DurableObjectState,
    env: WorkerEnv,
    options: ControllerOptions = {},
  ) {
    this.#ctx = ctx;
    this.#env = env;
    this.#clock = options.clock ?? DEFAULT_CLOCK;
    this.#retryGapMs = options.retryGapMs ?? 500;
  }

  #requireContainer(): DurableObjectContainer {
    if (!this.#ctx.container) {
      throw new Error("No container binding is configured for ApiContainer");
    }
    return this.#ctx.container;
  }

  async #waitForHealth(container: DurableObjectContainer): Promise<void> {
    const readyTimeoutMs = parseReadyTimeoutMs(this.#env);
    const deadline = this.#clock.now() + readyTimeoutMs;
    const tcpPort = container.getTcpPort(API_CONTAINER_PORT);
    let lastReason = "container did not answer /health";

    for (;;) {
      const remainingMs = deadline - this.#clock.now();
      if (remainingMs <= 0) {
        throw new Error(
          `API container failed to become healthy within ${readyTimeoutMs}ms (${lastReason})`,
        );
      }

      const controller = new AbortController();
      let cancelTimer: (() => void) | undefined;
      const setTimer = this.#clock.setTimer ?? DEFAULT_CLOCK.setTimer;
      const probeTimeout = new Promise<never>((_resolve, reject) => {
        cancelTimer = setTimer(remainingMs, () => {
          const timeoutErr = new Error("health probe timed out");
          controller.abort(timeoutErr);
          reject(timeoutErr);
        });
      });

      try {
        const res = await Promise.race([
          tcpPort.fetch(`http://container${API_HEALTH_PATH}`, {
            method: "GET",
            headers: { accept: "application/json" },
            signal: controller.signal,
          }),
          probeTimeout,
        ]);
        if (res.ok) {
          await res.body?.cancel?.();
          return;
        }
        lastReason = `/health returned HTTP ${res.status}`;
        await res.body?.cancel?.();
      } catch (error) {
        lastReason = error instanceof Error ? error.message : "connection failed";
      } finally {
        cancelTimer?.();
      }

      if (this.#clock.now() + this.#retryGapMs >= deadline) {
        throw new Error(
          `API container failed to become healthy within ${readyTimeoutMs}ms (${lastReason})`,
        );
      }
      await this.#clock.sleep(this.#retryGapMs);
    }
  }

  /**
   * Ensure the container is started with the current env fingerprint and
   * passing `/health`. If a Worker redeploy changed containment brakes, kill
   * switches, or secrets while the container stayed running, the stale process
   * is destroyed and restarted before serving traffic.
   */
  async ensureReady(): Promise<{ bootedNow: boolean }> {
    const container = this.#requireContainer();
    const inactivityTimeoutMs = parseInactivityTimeoutMs(this.#env);

    if (!container.running) {
      this.#healthy = false;
      this.#inactivityTimeoutApplied = false;
    }

    if (this.#readyPromise) {
      await this.#readyPromise;
      return { bootedNow: false };
    }

    const role = parseContainerRole(this.#env);
    const instanceType = parseInstanceType(this.#env);
    const imageDigest = normalizeImageDigest(
      this.#env.API_CONTAINER_IMAGE_DIGEST,
    );
    const containerEnv = buildContainerEnv(this.#env);
    const hasManagedImages =
      typeof container.images === "object" && container.images !== null;
    const managedImage = hasManagedImages
      ? container.images?.[CONTAINER_IMAGE_KEY]
      : undefined;
    if (hasManagedImages && !managedImage) {
      throw new ContainerEnvError(
        `Missing configured '${CONTAINER_IMAGE_KEY}' image on Durable Object container binding`,
        ["API_CONTAINER_IMAGE"],
      );
    }
    const desiredFingerprint = await computeContainerEnvFingerprint(
      containerEnv,
      role,
      instanceType,
      imageDigest,
    );

    if (
      container.running &&
      this.#healthy &&
      this.#appliedEnvFingerprint === desiredFingerprint
    ) {
      if (!this.#inactivityTimeoutApplied) {
        await container.setInactivityTimeout(inactivityTimeoutMs);
        this.#inactivityTimeoutApplied = true;
      }
      return { bootedNow: false };
    }

    let bootedNow = false;

    const boot = (async () => {
      if (container.running) {
        const persistedFingerprint =
          this.#appliedEnvFingerprint ??
          (await this.#ctx.storage?.get<string>("env_fingerprint"));
        if (persistedFingerprint !== desiredFingerprint) {
          await container.destroy("container env config changed");
          this.#healthy = false;
          this.#inactivityTimeoutApplied = false;
        }
      }

      if (!container.running) {
        await container.start({
          ...(hasManagedImages
            ? { image: managedImage, instance: instanceType }
            : {}),
          enableInternet: true,
          env: containerEnv,
          ...(role === "worker"
            ? { entrypoint: [...WORKER_CONTAINER_ENTRYPOINT] }
            : {}),
        });
        bootedNow = true;
        this.#bootCount += 1;
        this.#lastStartedAt = new Date(this.#clock.now()).toISOString();
      }

      await this.#ctx.storage?.put("env_fingerprint", desiredFingerprint);
      this.#appliedEnvFingerprint = desiredFingerprint;
      await container.setInactivityTimeout(inactivityTimeoutMs);
      this.#inactivityTimeoutApplied = true;
      await this.#waitForHealth(container);
      this.#healthy = true;
    })();

    this.#readyPromise = boot;
    try {
      await boot;
      return { bootedNow };
    } catch (error) {
      this.#healthy = false;
      throw error;
    } finally {
      this.#readyPromise = null;
    }
  }

  async keepWarm(): Promise<{ running: boolean; bootedNow: boolean }> {
    const { bootedNow } = await this.ensureReady();
    if (!bootedNow) {
      // Touch the container TCP port on every keep-warm tick so Cloudflare
      // Containers' inactivity timer resets even when no public HTTP traffic
      // hits the container (essential for HTTP-less worker containers).
      const container = this.#requireContainer();
      try {
        await this.#waitForHealth(container);
      } catch (error) {
        this.#healthy = false;
        throw error;
      }
    }
    return {
      running: Boolean(this.#ctx.container?.running),
      bootedNow,
    };
  }

  async fetch(request: Request): Promise<Response> {
    const workerCommit = normalizeWorkerCommit(this.#env.WORKER_COMMIT);
    const incomingUrl = new URL(request.url);

    // Value-free container harness status endpoint; never starts a stopped container.
    if (
      request.method === "GET" &&
      incomingUrl.pathname === CONTAINER_STATUS_PATH
    ) {
      let role: string;
      let instanceType: string;
      try {
        role = parseContainerRole(this.#env);
        instanceType = parseInstanceType(this.#env);
      } catch (error) {
        if (error instanceof ContainerEnvError) {
          return jsonResponse(
            503,
            {
              error: "CONTAINER_ENV_INCOMPLETE",
              missingKeys: error.missingKeys,
            },
            workerCommit,
          );
        }
        throw error;
      }
      return jsonResponse(
        200,
        {
          service: "gogocash-api-container",
          role,
          instanceType,
          running: Boolean(this.#ctx.container?.running),
          bootCount: this.#bootCount,
          lastStartedAt: this.#lastStartedAt,
          port: API_CONTAINER_PORT,
          workerCommit,
        },
        workerCommit,
      );
    }

    let role: "api" | "worker";
    try {
      role = parseContainerRole(this.#env);
    } catch (error) {
      if (error instanceof ContainerEnvError) {
        return jsonResponse(
          503,
          {
            error: "CONTAINER_ENV_INCOMPLETE",
            missingKeys: error.missingKeys,
          },
          workerCommit,
        );
      }
      throw error;
    }

    if (role === "worker") {
      return jsonResponse(
        404,
        {
          error: "WORKER_HTTP_DISABLED",
          message: "Worker container does not serve public HTTP routes",
        },
        workerCommit,
      );
    }

    try {
      await this.ensureReady();
    } catch (error) {
      if (error instanceof ContainerEnvError) {
        return jsonResponse(
          503,
          {
            error: "CONTAINER_ENV_INCOMPLETE",
            missingKeys: error.missingKeys,
          },
          workerCommit,
        );
      }
      return jsonResponse(
        503,
        {
          error: "CONTAINER_UNAVAILABLE",
          message: "API container is starting or unavailable",
        },
        workerCommit,
      );
    }

    const container = this.#requireContainer();
    const targetUrl = `http://container${incomingUrl.pathname}${incomingUrl.search}`;
    const forwardedHeaders = buildForwardedHeaders(request, incomingUrl);
    const hasBody = request.method !== "GET" && request.method !== "HEAD";

    const upstreamInit: RequestInit = {
      method: request.method,
      headers: forwardedHeaders,
      redirect: "manual",
      ...(hasBody ? { body: request.body } : {}),
    };

    try {
      const response = await container
        .getTcpPort(API_CONTAINER_PORT)
        .fetch(targetUrl, upstreamInit);
      return stampCommitHeader(response, workerCommit);
    } catch {
      this.#inactivityTimeoutApplied = false;
      this.#healthy = false;
      return jsonResponse(
        502,
        {
          error: "CONTAINER_UPSTREAM_ERROR",
          message: "API container failed to complete request",
        },
        workerCommit,
      );
    }
  }
}
