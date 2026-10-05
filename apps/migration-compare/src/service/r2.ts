// The nightly runner's object store (#3017 K9): read-only access to the
// private backup bucket in Cloudflare R2, through the pinned aws-cli 2.22.35
// the image ships (apps/migration-compare/Dockerfile). The runner only lists
// one night's prefix and downloads four objects; it never writes, copies or
// deletes.
//
// The credentials and the account's endpoint reach aws only through the
// child's environment, built from nothing but PATH and the AWS_* names
// below, so no COMPARE_ variable (the Postgres URL, the dead-man URL) is ever
// visible to aws, and no secret is ever on a command line. aws's own output
// is never echoed: a failure is an R2Error carrying a code and aws's exit
// status only.

import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";

import { ConfigError, setValue } from "./config.ts";

type Env = Readonly<Record<string, string | undefined>>;

export interface ObjectStore {
  /** Every key under `prefix`, in any order. */
  list(prefix: string): Promise<readonly string[]>;
  /** Writes the object's bytes to `destination`, which must not exist yet. */
  fetch(key: string, destination: string): Promise<void>;
}

export type R2ErrorCode = "r2-list-failed" | "r2-list-invalid" | "r2-fetch-failed";

/** A failed store call: the code and aws's exit status, never its output. */
export class R2Error extends Error {
  readonly code: R2ErrorCode;
  readonly status: number | null;

  constructor(code: R2ErrorCode, status: number | null) {
    super(status === null ? code : `${code} (exit ${status})`);
    this.name = "R2Error";
    this.code = code;
    this.status = status;
  }
}

export interface R2Config {
  readonly bucket: string;
  /** https://<account id>.r2.cloudflarestorage.com */
  readonly endpoint: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

/** A Cloudflare account id: 32 lowercase hex digits. */
const ACCOUNT_ID = /^[0-9a-f]{32}$/;
/** An R2 bucket name (S3 rules without dots). */
const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const SPACE_OR_CONTROL = /[\u0000- \u007f]/;

/** How long a listing may take, and a download of a full archive. */
const LIST_TIMEOUT_MS = 120_000;
const FETCH_TIMEOUT_MS = 3_600_000;
/** A listing of one night's prefix holds a handful of keys. */
const LIST_MAX_BUFFER = 8 * 1024 * 1024;

function required(env: Env, name: string): string {
  const value = setValue(env, name);
  if (value === null) throw new ConfigError(`${name} is not set`);
  return value;
}

/**
 * The store's configuration from COMPARE_R2_ACCOUNT_ID, COMPARE_R2_BUCKET,
 * COMPARE_R2_ACCESS_KEY_ID and COMPARE_R2_SECRET_ACCESS_KEY (a read-only key
 * for the private backup bucket, never the media R2_* names). Refusals name
 * the variable only.
 */
export function r2ConfigFromEnv(env: Env): R2Config {
  const accountId = required(env, "COMPARE_R2_ACCOUNT_ID");
  if (!ACCOUNT_ID.test(accountId)) {
    throw new ConfigError("COMPARE_R2_ACCOUNT_ID is not a Cloudflare account id (32 lowercase hex digits; not echoed)");
  }
  const bucket = required(env, "COMPARE_R2_BUCKET");
  if (!BUCKET.test(bucket)) throw new ConfigError("COMPARE_R2_BUCKET is not a bucket name (not echoed)");
  const accessKeyId = required(env, "COMPARE_R2_ACCESS_KEY_ID");
  const secretAccessKey = required(env, "COMPARE_R2_SECRET_ACCESS_KEY");
  for (const [name, value] of [
    ["COMPARE_R2_ACCESS_KEY_ID", accessKeyId],
    ["COMPARE_R2_SECRET_ACCESS_KEY", secretAccessKey],
  ] as const) {
    if (SPACE_OR_CONTROL.test(value)) throw new ConfigError(`${name} has a space or a control character (not echoed)`);
  }
  return { bucket, endpoint: `https://${accountId}.r2.cloudflarestorage.com`, accessKeyId, secretAccessKey };
}

/** aws's whole environment: PATH, the credentials, the endpoint and R2's quirks. */
function awsEnv(config: R2Config): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    AWS_ACCESS_KEY_ID: config.accessKeyId,
    AWS_SECRET_ACCESS_KEY: config.secretAccessKey,
    // aws-cli 2.13+ reads the endpoint from the environment, so the account
    // id stays off the command line.
    AWS_ENDPOINT_URL: config.endpoint,
    // R2 ignores the region; aws demands one.
    AWS_DEFAULT_REGION: "auto",
    // R2 rejects the CRC checksums aws-cli 2.23+ sends by default
    // (aws/aws-cli#9214); the image pins 2.22.35, and these keep the s3api
    // calls safe if the pin moves (scripts/backup/mongo-r2-backup.sh).
    AWS_REQUEST_CHECKSUM_CALCULATION: "when_required",
    AWS_RESPONSE_CHECKSUM_VALIDATION: "when_required",
    AWS_MAX_ATTEMPTS: "8",
    AWS_RETRY_MODE: "standard",
    // No instance-metadata probe, and no pager for JSON output.
    AWS_EC2_METADATA_DISABLED: "true",
    AWS_PAGER: "",
  };
}

interface Ran {
  readonly status: number | null;
  readonly stdout: string;
}

function runAws(
  awsBin: string,
  args: readonly string[],
  config: R2Config,
  options: { readonly timeoutMs: number; readonly maxBuffer: number },
): Promise<Ran> {
  return new Promise((resolveRun) => {
    execFile(
      awsBin,
      [...args],
      { env: awsEnv(config), timeout: options.timeoutMs, maxBuffer: options.maxBuffer, encoding: "utf8", windowsHide: true },
      (error, stdout) => {
        if (error === null) {
          resolveRun({ status: 0, stdout });
          return;
        }
        // A spawn failure has a string code (ENOENT); a non-zero exit, a
        // number; a timeout or buffer overrun kills the child (null).
        const status = typeof error.code === "number" ? error.code : null;
        resolveRun({ status: status === 0 ? null : status, stdout: "" });
      },
    );
  });
}

/**
 * The read-only store over aws-cli. `awsBin` is `aws` on PATH unless a test
 * substitutes a fake.
 */
export function awsCliObjectStore(config: R2Config, options?: { readonly awsBin?: string }): ObjectStore {
  const awsBin = options?.awsBin ?? "aws";
  return {
    async list(prefix) {
      // aws paginates list-objects-v2 itself and applies the query to the
      // whole result; an empty listing prints null.
      const ran = await runAws(
        awsBin,
        ["s3api", "list-objects-v2", "--bucket", config.bucket, "--prefix", prefix, "--query", "Contents[].Key", "--output", "json"],
        config,
        { timeoutMs: LIST_TIMEOUT_MS, maxBuffer: LIST_MAX_BUFFER },
      );
      if (ran.status !== 0) throw new R2Error("r2-list-failed", ran.status);
      let keys: unknown;
      try {
        keys = JSON.parse(ran.stdout);
      } catch {
        throw new R2Error("r2-list-invalid", null);
      }
      if (keys === null) return [];
      if (!Array.isArray(keys) || !keys.every((key) => typeof key === "string")) {
        throw new R2Error("r2-list-invalid", null);
      }
      return keys;
    },
    async fetch(key, destination) {
      const ran = await runAws(awsBin, ["s3api", "get-object", "--bucket", config.bucket, "--key", key, destination], config, {
        timeoutMs: FETCH_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
      });
      if (ran.status !== 0) {
        // A partial download is removed; the runner also removes its whole
        // work directory.
        await rm(destination, { force: true });
        throw new R2Error("r2-fetch-failed", ran.status);
      }
    },
  };
}
