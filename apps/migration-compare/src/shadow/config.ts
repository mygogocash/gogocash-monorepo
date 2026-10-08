/**
 * Shadow-read switch for the compare-side sampler (#3011). Same fail-closed
 * rule as the Nest interceptor: only `DB_SHADOW=postgres` enables. Default
 * unset leaves the sampler inert.
 */

type Env = Readonly<Record<string, string | undefined>>;

export function shadowReadsEnabled(env: Env = process.env): boolean {
  return env.DB_SHADOW === "postgres";
}
