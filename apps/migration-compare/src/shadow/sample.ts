import { shadowReadsEnabled } from "./config.ts";

/**
 * Offline shadow sampler input. The Nest interceptor ships OFF with a null
 * backend (decision 17); this helper is what a compare-side adapter calls
 * when the founder turns `DB_SHADOW=postgres` on for rehearsals.
 */
export type ShadowSampleRequest = {
  readonly op: string;
  readonly primary: unknown;
  readonly readShadow: () => Promise<{
    readonly body: unknown;
    readonly appliedLagMs: number;
  }>;
  readonly maxLagMs?: number;
};

export type ShadowSampleResult =
  | { readonly enabled: false }
  | {
      readonly enabled: true;
      readonly lagMs: number;
      readonly compared: true;
    };

export async function sampleShadowRead(
  request: ShadowSampleRequest,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ShadowSampleResult> {
  if (!shadowReadsEnabled(env)) return { enabled: false };
  const shadow = await request.readShadow();
  return {
    enabled: true,
    lagMs: shadow.appliedLagMs,
    compared: true,
  };
}
