/**
 * G4 evidence-source selector. The founder sets `OPS_RUN_G4_SOURCE` to one of
 * `depot`, `github` or `bucket`. Unset, empty or `unconfigured` keeps apply
 * fail-closed (exit 4). No ops-run flag selects a source.
 *
 * Credentials for a selected source are required; leftover tokens without a
 * selector do not enable G4. Parse takes an injected env object and never
 * reads the process environment. Messages never echo a value.
 */
import { G4_BUCKET_ACCOUNT, G4_BUCKET_NAME, bucketDrillEvidenceSource, bucketObjectOrDefault } from "./g4-bucket.ts";
import { depotDrillEvidenceSource } from "./g4-depot.ts";
import { GITHUB_CHECK_RUN_ID, githubDrillEvidenceSource } from "./g4-github.ts";
import { failClosedSource, unconfiguredDrillEvidenceSource, type DrillEvidenceSource } from "./g4.ts";
import type { G4Http } from "./g4-http.ts";

export const G4_SOURCE_ENV = "OPS_RUN_G4_SOURCE";
export const G4_DEPOT_TOKEN_ENV = "OPS_RUN_G4_DEPOT_TOKEN";
export const G4_GITHUB_TOKEN_ENV = "OPS_RUN_G4_GITHUB_TOKEN";
export const G4_GITHUB_RUN_ID_ENV = "OPS_RUN_G4_GITHUB_RUN_ID";
export const G4_BUCKET_ACCOUNT_ENV = "OPS_RUN_G4_BUCKET_ACCOUNT";
export const G4_BUCKET_NAME_ENV = "OPS_RUN_G4_BUCKET_NAME";
export const G4_BUCKET_OBJECT_ENV = "OPS_RUN_G4_BUCKET_OBJECT";
export const G4_BUCKET_ACCESS_ID_ENV = "OPS_RUN_G4_BUCKET_ACCESS_ID";
export const G4_BUCKET_ACCESS_KEY_ENV = "OPS_RUN_G4_BUCKET_ACCESS_KEY";

/** Every G4 variable the image wrapper must forward, in hand-off order. */
export const G4_FORWARDED_ENV = [
  G4_SOURCE_ENV,
  G4_DEPOT_TOKEN_ENV,
  G4_GITHUB_TOKEN_ENV,
  G4_GITHUB_RUN_ID_ENV,
  G4_BUCKET_ACCOUNT_ENV,
  G4_BUCKET_NAME_ENV,
  G4_BUCKET_OBJECT_ENV,
  G4_BUCKET_ACCESS_ID_ENV,
  G4_BUCKET_ACCESS_KEY_ENV,
] as const;

export type G4SourceKind = "unconfigured" | "depot" | "github" | "bucket" | "invalid";

export type G4SourceConfig =
  | { readonly kind: "unconfigured" }
  | { readonly kind: "depot"; readonly token: string }
  | { readonly kind: "github"; readonly token: string; readonly runId: string }
  | {
      readonly kind: "bucket";
      readonly account: string;
      readonly bucket: string;
      readonly object: string;
      readonly accessId: string;
      readonly accessKey: string;
    }
  | { readonly kind: "invalid"; readonly code: string };

function read(env: Readonly<Record<string, string | undefined>>, name: string): string {
  return env[name] ?? "";
}

export function parseG4SourceConfig(env: Readonly<Record<string, string | undefined>>): G4SourceConfig {
  const raw = read(env, G4_SOURCE_ENV).trim();
  if (raw === "" || raw === "unconfigured") return { kind: "unconfigured" };
  if (raw === "depot") {
    const token = read(env, G4_DEPOT_TOKEN_ENV);
    if (token === "") return { kind: "invalid", code: "G4_DEPOT_NOT_CONFIGURED" };
    return { kind: "depot", token };
  }
  if (raw === "github") {
    const token = read(env, G4_GITHUB_TOKEN_ENV);
    const runId = read(env, G4_GITHUB_RUN_ID_ENV);
    if (token === "" || runId === "") return { kind: "invalid", code: "G4_GITHUB_NOT_CONFIGURED" };
    if (!GITHUB_CHECK_RUN_ID.test(runId)) return { kind: "invalid", code: "G4_GITHUB_RUN_ID_MALFORMED" };
    return { kind: "github", token, runId };
  }
  if (raw === "bucket") {
    const account = read(env, G4_BUCKET_ACCOUNT_ENV);
    const bucket = read(env, G4_BUCKET_NAME_ENV);
    const accessId = read(env, G4_BUCKET_ACCESS_ID_ENV);
    const accessKey = read(env, G4_BUCKET_ACCESS_KEY_ENV);
    const object = bucketObjectOrDefault(read(env, G4_BUCKET_OBJECT_ENV));
    if (
      !G4_BUCKET_ACCOUNT.test(account) ||
      !G4_BUCKET_NAME.test(bucket) ||
      accessId === "" ||
      accessKey === "" ||
      object === null
    ) {
      return { kind: "invalid", code: "G4_BUCKET_NOT_CONFIGURED" };
    }
    return { kind: "bucket", account, bucket, object, accessId, accessKey };
  }
  return { kind: "invalid", code: "G4_EVIDENCE_SOURCE_UNKNOWN" };
}

const INVALID_MESSAGES: Record<string, string> = {
  G4_EVIDENCE_SOURCE_UNKNOWN: "OPS_RUN_G4_SOURCE is not unconfigured, depot, github or bucket.",
  G4_DEPOT_NOT_CONFIGURED: "OPS_RUN_G4_SOURCE=depot needs OPS_RUN_G4_DEPOT_TOKEN.",
  G4_GITHUB_NOT_CONFIGURED: "OPS_RUN_G4_SOURCE=github needs OPS_RUN_G4_GITHUB_TOKEN and OPS_RUN_G4_GITHUB_RUN_ID.",
  G4_GITHUB_RUN_ID_MALFORMED: "OPS_RUN_G4_GITHUB_RUN_ID must be a decimal GitHub check-run id.",
  G4_BUCKET_NOT_CONFIGURED:
    "OPS_RUN_G4_SOURCE=bucket needs a well-formed account, bucket, access id and access key (object optional).",
};

export function createDrillEvidenceSource(config: G4SourceConfig, http: G4Http): DrillEvidenceSource {
  switch (config.kind) {
    case "unconfigured":
      return unconfiguredDrillEvidenceSource;
    case "invalid":
      return failClosedSource(config.code, INVALID_MESSAGES[config.code] ?? "the G4 evidence source is not configured");
    case "depot":
      return depotDrillEvidenceSource(config, http);
    case "github":
      return githubDrillEvidenceSource(config, http);
    case "bucket":
      return bucketDrillEvidenceSource(config, http);
    default: {
      const _exhaustive: never = config;
      void _exhaustive;
      return failClosedSource("G4_EVIDENCE_SOURCE_UNKNOWN", INVALID_MESSAGES.G4_EVIDENCE_SOURCE_UNKNOWN);
    }
  }
}
