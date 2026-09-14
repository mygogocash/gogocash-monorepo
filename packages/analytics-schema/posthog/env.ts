/**
 * PH-3.1 — environment-variable contract for `bin/plan.ts` / `bin/apply.ts`.
 *
 * Kept as a pure module (no `process.env` reads inside) so `env.test.ts`
 * exercises the exact same logic the CLI uses, without needing to fork a
 * process or mutate global env state.
 *
 * Every thrown message names the *variable*, never its value — even the
 * "both are missing" case must not echo back an unrelated var some caller
 * happened to pass in the same env-like object.
 */

export type EnvLike = Readonly<Record<string, string | undefined>>;

export interface PostHogCredentials {
  apiKey: string;
  projectId: string;
  /** Ingestion or API host; `PostHogClient` normalizes either form. Undefined = caller's default. */
  host?: string;
}

export function loadPostHogCredentials(env: EnvLike): PostHogCredentials {
  const apiKey = env.POSTHOG_PERSONAL_API_KEY;
  const projectId = env.POSTHOG_PROJECT_ID;

  const missing: string[] = [];
  if (!apiKey) missing.push("POSTHOG_PERSONAL_API_KEY");
  if (!projectId) missing.push("POSTHOG_PROJECT_ID");
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(", ")}. ` +
        "Set them from Settings > Project > Personal API Keys / Project ID before running plan/apply.",
    );
  }

  return {
    apiKey: apiKey!,
    projectId: projectId!,
    ...(env.POSTHOG_HOST ? { host: env.POSTHOG_HOST } : {}),
  };
}

const SUBSCRIBER_IDS_VAR = "POSTHOG_ALERT_SUBSCRIBER_IDS";

/**
 * Resolve alert recipient LABELS to PostHog numeric user ids.
 *
 * The manifest carries labels (`subscribers: ["founder"]`) rather than ids so
 * it stays reviewable, env-agnostic, and free of personal data. The mapping
 * lives in `POSTHOG_ALERT_SUBSCRIBER_IDS`, formatted `label=id[,label=id]*`:
 *
 *   POSTHOG_ALERT_SUBSCRIBER_IDS="founder=12345"
 *
 * Find an id without adding an API scope: `GET /api/projects/:id/dashboards/`
 * already returns `created_by` as a user object carrying `id` and `email`.
 *
 * Returns an empty map for an empty label set, so a manifest with no synced
 * alerts never requires the variable at all. Errors name the variable and the
 * unresolved labels only — never an id — per this module's header contract.
 */
export function resolveAlertSubscriberIds(
  env: EnvLike,
  labels: readonly string[],
): Map<string, number> {
  const wanted = [...new Set(labels)];
  if (wanted.length === 0) return new Map();

  const raw = env[SUBSCRIBER_IDS_VAR];
  if (!raw || raw.trim() === "") {
    throw new Error(
      `Missing required environment variable: ${SUBSCRIBER_IDS_VAR}. ` +
        `Expected "label=id" pairs covering: ${wanted.join(", ")}.`,
    );
  }

  const resolved = new Map<string, number>();
  const malformed: string[] = [];
  for (const pair of raw.split(",")) {
    const entry = pair.trim();
    if (entry === "") continue;
    const at = entry.indexOf("=");
    const label = at === -1 ? "" : entry.slice(0, at).trim();
    const value = at === -1 ? "" : entry.slice(at + 1).trim();
    // Integer ids only: PostHog's `subscribed_users` is a list of Django user
    // primary keys, and a silently-NaN id would create an alert with no
    // recipients, which is the exact failure this field exists to prevent.
    if (label === "" || !/^\d+$/.test(value)) {
      malformed.push(label === "" ? "(unnamed)" : label);
      continue;
    }
    resolved.set(label, Number(value));
  }

  if (malformed.length > 0) {
    throw new Error(
      `${SUBSCRIBER_IDS_VAR} has malformed entries for: ${malformed.join(", ")}. ` +
        'Expected comma-separated "label=<integer user id>" pairs.',
    );
  }

  const missing = wanted.filter((label) => !resolved.has(label));
  if (missing.length > 0) {
    throw new Error(
      `${SUBSCRIBER_IDS_VAR} is missing an id for alert subscriber label(s): ${missing.join(", ")}.`,
    );
  }

  return resolved;
}

const REQUIRED_CONFIRM_VALUE = "1";

/**
 * `apply` mutates a live PostHog project — this is the one required,
 * deliberately inconvenient guard against running it by accident (e.g. a
 * copy-pasted `npm run analytics:posthog:apply` in the wrong terminal).
 */
export function assertApplyConfirmed(env: EnvLike): void {
  if (env.CONFIRM_POSTHOG_APPLY !== REQUIRED_CONFIRM_VALUE) {
    throw new Error(
      `Refusing to apply: set CONFIRM_POSTHOG_APPLY=${REQUIRED_CONFIRM_VALUE} to confirm you intend to mutate the live PostHog project.`,
    );
  }

  if (
    !env.POSTHOG_PROJECT_ID ||
    env.CONFIRM_POSTHOG_PROJECT_ID !== env.POSTHOG_PROJECT_ID
  ) {
    throw new Error(
      "Refusing to apply: CONFIRM_POSTHOG_PROJECT_ID must exactly match POSTHOG_PROJECT_ID.",
    );
  }
}

/**
 * Second half of the apply gate: proves the operator read a plan.
 *
 * Depot CI cannot enforce a reviewer approval on the apply job — its
 * compatibility matrix lists `jobs.<job_id>.environment` ("Deployment
 * environments") as unsupported, so the environment name there only scopes
 * secrets. This check is what replaces that missing approval: the operator
 * dispatches with the digest printed by a plan they actually looked at, and
 * apply recomputes it against live state immediately before mutating. A
 * stale digest means the project moved under them, so it fails closed.
 *
 * Unlike the rest of this module, the message DOES echo a value. A plan
 * digest is a one-way hash of field names and entity keys (see `diff.ts`) —
 * never a credential — and printing the fresh one is the whole recovery path.
 */
export function assertPlanDigestConfirmed(
  env: EnvLike,
  actualDigest: string,
): void {
  // Operators paste this out of a CI step summary, so surrounding whitespace
  // and casing are transcription noise, not a signal worth failing on.
  const confirmed = env.CONFIRM_POSTHOG_PLAN_DIGEST?.trim().toLowerCase();

  if (!confirmed) {
    throw new Error(
      "Refusing to apply: set CONFIRM_POSTHOG_PLAN_DIGEST to the digest of a plan you read. " +
        `The plan for the current live state is ${actualDigest}.`,
    );
  }

  if (confirmed !== actualDigest) {
    throw new Error(
      "Refusing to apply: CONFIRM_POSTHOG_PLAN_DIGEST does not match the current plan, so the " +
        "project changed since that plan was read. Re-run plan, review the diff, then dispatch " +
        `again with ${actualDigest}.`,
    );
  }
}
