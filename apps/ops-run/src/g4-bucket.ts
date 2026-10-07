/**
 * G4 adapter (c): a drill-written record in the private evidence bucket.
 *
 * The object is value-free JSON under a configured key (default
 * `g4/mongo-restore-drill.json`) on Cloudflare R2. The adapter reads it with
 * SigV4; it never writes. The drill does not yet produce the object — that
 * is a founder enablement step after choosing this source.
 */
import { createHash, createHmac } from "node:crypto";

import { EVIDENCE_KEY_PATTERN } from "./cli.ts";
import { G4EvidenceError, RUN_ID_PATTERN, type DrillPass } from "./g4.ts";
import { asJsonObject, httpErrorCode, parseJsonValue, type G4Http } from "./g4-http.ts";

export const G4_BUCKET_OBJECT_DEFAULT = "g4/mongo-restore-drill.json";
export const G4_BUCKET_RECORD_KIND = "mongo-restore-drill";
export const G4_BUCKET_RECORD_VERSION = 1;
export const G4_BUCKET_REGION = "auto";
export const G4_R2_HOST_SUFFIX = ".r2.cloudflarestorage.com";
/** Cloudflare account ids are 32 hex; refuse dots so the host cannot be steered. */
export const G4_BUCKET_ACCOUNT = /^[a-f0-9]{32}$/;
export const G4_BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const FINISHED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const RECORD_KEYS = new Set(["v", "kind", "verdict", "trigger", "run_id", "finished_at"]);

export interface BucketAdapterConfig {
  readonly account: string;
  readonly bucket: string;
  readonly object: string;
  readonly accessId: string;
  readonly accessKey: string;
}

export interface SignS3GetInput {
  readonly host: string;
  readonly path: string;
  readonly accessId: string;
  readonly accessKey: string;
  readonly region: string;
  readonly now: Date;
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function uriEncodePath(path: string): string {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`))
    .join("/");
}

/** AWS SigV4 headers for a GET with an empty payload. Region `auto` is R2. */
export function signS3Get(input: SignS3GetInput): Record<string, string> {
  const amzDate = input.now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const dateStamp = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    host: input.host,
    "x-amz-content-sha256": EMPTY_SHA256,
    "x-amz-date": amzDate,
  };
  const signedNames = Object.keys(headers).sort();
  const canonicalHeaders = signedNames.map((name) => `${name}:${headers[name]}\n`).join("");
  const signedHeaders = signedNames.join(";");
  const canonicalRequest = ["GET", uriEncodePath(input.path), "", canonicalHeaders, signedHeaders, EMPTY_SHA256].join("\n");
  const scope = `${dateStamp}/${input.region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, createHash("sha256").update(canonicalRequest, "utf8").digest("hex")].join("\n");
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${input.accessKey}`, dateStamp), input.region), "s3"), "aws4_request");
  const signature = hmac(signingKey, stringToSign).toString("hex");
  return {
    host: input.host,
    "x-amz-content-sha256": EMPTY_SHA256,
    "x-amz-date": amzDate,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

export function formatG4BucketRecord(pass: DrillPass): string {
  return `${JSON.stringify({
    v: G4_BUCKET_RECORD_VERSION,
    kind: G4_BUCKET_RECORD_KIND,
    verdict: "PASS",
    trigger: "schedule",
    run_id: pass.runId,
    finished_at: pass.finishedAt.toISOString(),
  })}\n`;
}

export function parseG4BucketRecord(text: string): DrillPass | null {
  const body = asJsonObject(parseJsonValue(text));
  for (const key of Object.keys(body)) {
    if (!RECORD_KEYS.has(key)) throw new G4EvidenceError("G4_EVIDENCE_MALFORMED", "the bucket drill record held an unexpected key");
  }
  if (body.v !== G4_BUCKET_RECORD_VERSION || body.kind !== G4_BUCKET_RECORD_KIND) {
    throw new G4EvidenceError("G4_EVIDENCE_MALFORMED", "the bucket drill record was not a v1 mongo-restore-drill record");
  }
  if (body.verdict !== "PASS" || body.trigger !== "schedule") return null;
  const runId = body.run_id;
  const finished = body.finished_at;
  if (typeof runId !== "string" || !RUN_ID_PATTERN.test(runId) || typeof finished !== "string" || !FINISHED_AT.test(finished)) {
    throw new G4EvidenceError("G4_EVIDENCE_MALFORMED", "the bucket drill record was malformed");
  }
  const finishedAt = new Date(finished);
  if (Number.isNaN(finishedAt.getTime())) throw new G4EvidenceError("G4_EVIDENCE_MALFORMED", "the bucket drill record had no finish time");
  return { runId, finishedAt };
}

export function bucketObjectOrDefault(object: string | undefined): string | null {
  const value = object ?? "";
  if (value === "") return G4_BUCKET_OBJECT_DEFAULT;
  return EVIDENCE_KEY_PATTERN.test(value) ? value : null;
}

export function bucketDrillEvidenceSource(config: BucketAdapterConfig, http: G4Http, now: () => Date = () => new Date()) {
  return {
    async newestScheduledPass(): Promise<DrillPass | null> {
      if (!G4_BUCKET_ACCOUNT.test(config.account) || !G4_BUCKET_NAME.test(config.bucket) || !EVIDENCE_KEY_PATTERN.test(config.object)) {
        throw new G4EvidenceError("G4_BUCKET_NOT_CONFIGURED", "the G4 bucket source is missing a well-formed account, bucket or object");
      }
      const host = `${config.account}${G4_R2_HOST_SUFFIX}`;
      const path = `/${config.bucket}/${config.object}`;
      const signed = signS3Get({
        host,
        path,
        accessId: config.accessId,
        accessKey: config.accessKey,
        region: G4_BUCKET_REGION,
        now: now(),
      });
      const response = await http({
        method: "GET",
        url: `https://${host}${path}`,
        headers: signed,
      });
      if (response.status === 404) return null;
      if (response.status !== 200) {
        throw new G4EvidenceError(httpErrorCode("G4_BUCKET", response.status), "the bucket drill record could not be read");
      }
      return parseG4BucketRecord(response.body);
    },
  };
}
