/**
 * Put snapshot keys back onto the live `process.env` object.
 * Callers that spread a new object drop keys other suites added on the
 * original, and they break identity checks. Delete extras, then write values.
 */
export function restoreProcessEnv(snapshot: NodeJS.ProcessEnv): void {
  const env = process.env;
  for (const key of Object.keys(env)) {
    if (!(key in snapshot)) delete env[key];
  }
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) delete env[key];
    else if (env[key] !== value) env[key] = value;
  }
}
