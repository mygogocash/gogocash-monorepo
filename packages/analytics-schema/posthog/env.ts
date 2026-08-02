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
