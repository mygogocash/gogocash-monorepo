declare module "cloudflare:workers" {
  export interface ContainerTcpPort {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  }

  export interface ContainerStartOptions {
    enableInternet?: boolean;
    entrypoint?: string[];
    env?: Record<string, string>;
  }

  export interface DurableObjectContainer {
    readonly running: boolean;
    start(options?: ContainerStartOptions): void;
    destroy(reason?: string): Promise<void>;
    setInactivityTimeout(timeoutMs: number): Promise<void>;
    getTcpPort(port: number): ContainerTcpPort;
  }

  export interface DurableObjectStorage {
    get<T = unknown>(key: string): Promise<T | undefined>;
    put<T = unknown>(key: string, value: T): Promise<void>;
  }

  export interface DurableObjectState {
    readonly container?: DurableObjectContainer;
    readonly storage?: DurableObjectStorage;
    blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
  }

  export interface DurableObjectId {
    toString(): string;
  }

  export interface DurableObjectStub {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
    keepWarm?(): Promise<{ running: boolean; bootedNow: boolean }>;
  }

  export interface DurableObjectNamespace {
    idFromName(name: string): DurableObjectId;
    get(
      id: DurableObjectId,
      options?: { locationHint?: string },
    ): DurableObjectStub;
  }

  export interface ScheduledController {
    readonly scheduledTime: number;
    readonly cron: string;
    noRetry(): void;
  }

  export interface ExecutionContext {
    waitUntil(promise: Promise<unknown>): void;
    passThroughOnException(): void;
  }

  export class DurableObject<TEnv = Record<string, unknown>> {
    protected readonly ctx: DurableObjectState;
    protected readonly env: TEnv;
    constructor(ctx: DurableObjectState, env: TEnv);
  }
}
