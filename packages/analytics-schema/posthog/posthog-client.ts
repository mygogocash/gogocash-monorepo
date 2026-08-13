/**
 * PH-3.1 — thin, typed wrapper around the PostHog REST API for the
 * entity kinds this manifest manages (Actions, Cohorts, Insights,
 * Dashboards, Alerts). `plan.ts`/`apply.ts` are the only callers; keeping
 * I/O isolated here is what lets `translate.ts`/`diff.ts` stay pure and
 * unit-testable without a network.
 *
 * Every error message is built from `response.status` only — the API key
 * is captured in a closure and is never interpolated into a thrown string,
 * so a stack trace surfaced in CI/logs can't leak the secret.
 */

import type { RemoteEntity } from "./diff.ts";
import { normalizeRemoteAlert, normalizeRemoteDashboard } from "./translate.ts";

/**
 * PostHog Cloud splits ingestion (`*.i.posthog.com`) from the private REST
 * API (`*.posthog.com`). Deliberately duplicated (not imported) from
 * `apps/api/src/analytics/posthog-person-deletion.service.ts` — this package
 * has no dependency on `apps/api`, and the mapping is a two-line pure
 * function, not worth a cross-package coupling to share.
 */
export function resolvePostHogApiHost(rawHost: string | undefined): string {
  const host = (rawHost || "https://us.posthog.com").replace(/\/$/, "");
  const approvedHosts = new Map([
    ["https://us.i.posthog.com", "https://us.posthog.com"],
    ["https://eu.i.posthog.com", "https://eu.posthog.com"],
    ["https://us.posthog.com", "https://us.posthog.com"],
    ["https://eu.posthog.com", "https://eu.posthog.com"],
  ]);
  const apiHost = approvedHosts.get(host.toLowerCase());
  if (!apiHost) {
    throw new Error(
      "POSTHOG_HOST must be an approved PostHog Cloud US or EU origin.",
    );
  }
  return apiHost;
}

export interface PostHogClientConfig {
  apiKey: string;
  projectId: string;
  /** Accepts either the ingestion host or the API host; both resolve correctly. */
  host?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

type ResourcePath = "actions" | "cohorts" | "insights" | "dashboards" | "alerts";

interface ListResponse {
  results?: RemoteEntity[];
  next?: string | null;
}

const DEFAULT_TIMEOUT_MS = 10_000;

export class PostHogClient {
  private readonly apiKey: string;
  private readonly projectId: string;
  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(config: PostHogClientConfig) {
    this.apiKey = config.apiKey;
    this.projectId = config.projectId;
    this.apiBase = resolvePostHogApiHost(config.host);
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  listActions(): Promise<RemoteEntity[]> {
    return this.listAll("actions");
  }

  listCohorts(): Promise<RemoteEntity[]> {
    return this.listAll("cohorts");
  }

  listInsights(): Promise<RemoteEntity[]> {
    return this.listAll("insights");
  }

  async listDashboards(): Promise<RemoteEntity[]> {
    return (await this.listAll("dashboards")).map(normalizeRemoteDashboard);
  }

  async listAlerts(): Promise<RemoteEntity[]> {
    // PostHog returns alerts in a read representation (expanded subscribers and
    // insight, threshold carrying server ids). Collapse to the write shape at
    // the single point both plan.ts and apply.ts fetch from, so `diff.ts` stays
    // pure and does not report permanent drift on every run.
    return (await this.listAll("alerts")).map(normalizeRemoteAlert);
  }

  createAction(payload: Record<string, unknown>): Promise<RemoteEntity> {
    return this.create("actions", payload);
  }

  updateAction(id: number | string, payload: Record<string, unknown>): Promise<RemoteEntity> {
    return this.update("actions", id, payload);
  }

  createCohort(payload: Record<string, unknown>): Promise<RemoteEntity> {
    return this.create("cohorts", payload);
  }

  updateCohort(id: number | string, payload: Record<string, unknown>): Promise<RemoteEntity> {
    return this.update("cohorts", id, payload);
  }

  createInsight(payload: Record<string, unknown>): Promise<RemoteEntity> {
    return this.create("insights", payload);
  }

  updateInsight(id: number | string, payload: Record<string, unknown>): Promise<RemoteEntity> {
    return this.update("insights", id, payload);
  }

  createDashboard(payload: Record<string, unknown>): Promise<RemoteEntity> {
    return this.create("dashboards", payload);
  }

  updateDashboard(id: number | string, payload: Record<string, unknown>): Promise<RemoteEntity> {
    return this.update("dashboards", id, payload);
  }

  createAlert(payload: Record<string, unknown>): Promise<RemoteEntity> {
    return this.create("alerts", payload);
  }

  updateAlert(id: number | string, payload: Record<string, unknown>): Promise<RemoteEntity> {
    return this.update("alerts", id, payload);
  }

  /** Replaces an existing insight's managed dashboard memberships in one PATCH. */
  setInsightDashboards(
    insightId: number | string,
    dashboardIds: Array<number | string>,
  ): Promise<RemoteEntity> {
    return this.update("insights", insightId, { dashboards: dashboardIds });
  }

  private async listAll(resource: ResourcePath): Promise<RemoteEntity[]> {
    const all: RemoteEntity[] = [];
    let url: string | null = this.collectionUrl(resource);

    while (url) {
      const response = await this.request(url, { method: "GET" });
      const body = (await response.json()) as ListResponse;
      all.push(...(body.results ?? []));
      url = body.next ? this.paginationUrl(resource, body.next) : null;
    }

    return all;
  }

  private async create(
    resource: ResourcePath,
    payload: Record<string, unknown>,
  ): Promise<RemoteEntity> {
    const response = await this.request(this.collectionUrl(resource), {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return (await response.json()) as RemoteEntity;
  }

  private async update(
    resource: ResourcePath,
    id: number | string,
    payload: Record<string, unknown>,
  ): Promise<RemoteEntity> {
    const response = await this.request(this.resourceUrl(resource, id), {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    return (await response.json()) as RemoteEntity;
  }

  /** Current project settings — lets `plan` diff project config without mutating. */
  async getProject(): Promise<Record<string, unknown>> {
    const response = await this.request(this.projectUrl(), { method: "GET" });
    return (await response.json()) as Record<string, unknown>;
  }

  /**
   * Patches project settings. PostHog replaces nested config objects wholesale,
   * so only ever send keys the manifest fully owns — see `ProjectConfigDef`.
   */
  async updateProject(
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const response = await this.request(this.projectUrl(), {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    return (await response.json()) as Record<string, unknown>;
  }

  private projectUrl(): string {
    return `${this.apiBase}/api/projects/${encodeURIComponent(this.projectId)}/`;
  }

  private collectionUrl(resource: ResourcePath): string {
    return `${this.apiBase}/api/projects/${encodeURIComponent(this.projectId)}/${resource}/`;
  }

  private resourceUrl(resource: ResourcePath, id: number | string): string {
    return `${this.collectionUrl(resource)}${encodeURIComponent(String(id))}/`;
  }

  private paginationUrl(resource: ResourcePath, next: string): string {
    let parsed: URL;
    try {
      parsed = new URL(next, this.apiBase);
    } catch {
      throw new Error("PostHog API returned an invalid pagination URL.");
    }
    const collection = new URL(this.collectionUrl(resource));
    if (
      parsed.origin !== collection.origin ||
      parsed.pathname !== collection.pathname ||
      parsed.username ||
      parsed.password ||
      parsed.hash
    ) {
      throw new Error(
        "PostHog API pagination left the approved project collection.",
      );
    }
    return parsed.toString();
  }

  private assertTrustedRequestUrl(rawUrl: string): void {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error("PostHog API request URL is invalid.");
    }
    const projectPrefix = `/api/projects/${encodeURIComponent(this.projectId)}/`;
    if (
      parsed.origin !== this.apiBase ||
      !parsed.pathname.startsWith(projectPrefix) ||
      parsed.username ||
      parsed.password ||
      parsed.hash
    ) {
      throw new Error("PostHog API request left the approved project origin.");
    }
  }

  private async request(url: string, init: { method: string; body?: string }): Promise<Response> {
    this.assertTrustedRequestUrl(url);
    const response = await this.fetchImpl(url, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      ...(init.body !== undefined ? { body: init.body } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      throw new Error(`PostHog API request failed: HTTP ${response.status} (${url})`);
    }

    return response;
  }
}
