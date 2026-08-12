// API docs (Swagger UI) exposure policy.
//
// The docs route mounts the entire API surface — every path, DTO, and schema.
// Serving it in production hands that map to anyone who finds the URL, and the
// URL is documented in-repo (docs/TECH_STACK.md), so it is not secret.
//
// Policy: expose docs everywhere EXCEPT production. Production stays off unless
// ops explicitly opts in with ENABLE_API_DOCS=1 (e.g. to debug a live issue),
// which keeps the escape hatch without making exposure the default. An empty
// env in dev/test/staging reproduces the prior always-on behavior.

export type ApiDocsExposureEnv = {
  readonly nodeEnv: string | undefined;
  readonly enableApiDocs: string | undefined;
};

/** True when the Swagger UI route should be mounted for this environment. */
export function shouldExposeApiDocs(env: ApiDocsExposureEnv): boolean {
  if (env.nodeEnv === 'production') {
    return env.enableApiDocs?.trim() === '1';
  }
  return true;
}
