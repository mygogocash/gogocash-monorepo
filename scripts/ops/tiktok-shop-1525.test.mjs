import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  CONFIRM_APPLY_VALUE,
  CPS_OFFER_ID,
  MAX_CLEAR_BATCH,
  WRONG_B2B_OFFER_ID,
  classifyStuckRow,
  filterClearableRows,
  parseRemediateArgs,
  redactSecrets,
  requireAdminCredentialsForApply,
  requireApplyConfirmation,
  requireClearBatchSize,
  requireStuckRows,
  resolveAdminToken,
  resolveApiUrl,
  summarizeOffer,
} from "./tiktok-shop-1525-lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const auditScript = resolve(here, "tiktok-shop-1525-audit.mjs");
const remediateScript = resolve(here, "tiktok-shop-1525-remediate.mjs");
const packageJson = JSON.parse(
  readFileSync(resolve(here, "../../package.json"), "utf8"),
);

function expectedOpaque(value) {
  return createHash("sha256").update(String(value), "utf8").digest("hex").slice(0, 16);
}

function runRemediate(argv, env) {
  return spawnSync(process.execPath, [remediateScript, ...argv], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
  });
}

function runAudit(argv, env) {
  return spawnSync(process.execPath, [auditScript, ...argv], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
  });
}

test("classifyStuckRow > given a reservation > then omits raw user_id and hashes it", () => {
  const row = classifyStuckRow({
    _id: "res-1",
    user_id: "user-secret-99",
    offer_id: 4896,
    merchant_id: 103742,
    status: "provider_started",
    lease_expires_at: "2026-08-01T00:00:00.000Z",
  });
  assert.equal(Object.hasOwn(row, "user_id"), false);
  assert.equal(row.user_id_opaque, expectedOpaque("user-secret-99"));
  assert.equal(row.reservation_id, "res-1");
  assert.equal(row.clearable_hint, true);
});

test("classifyStuckRow > given provider_status_code > then is not clearable", () => {
  const row = classifyStuckRow({
    _id: "res-2",
    user_id: "u",
    offer_id: 4896,
    merchant_id: 103742,
    status: "provider_started",
    lease_expires_at: "2026-08-01T00:00:00.000Z",
    provider_status_code: 503,
  });
  assert.equal(row.clearable_hint, false);
});

test("parseRemediateArgs > given no flags > then clears only wrong B2B offer 4896", () => {
  assert.deepEqual(parseRemediateArgs([]), {
    apply: false,
    json: false,
    includeCps: false,
    clearOfferIds: [WRONG_B2B_OFFER_ID],
  });
});

test("parseRemediateArgs > given --include-cps-5005 > then also allows CPS offer 5005", () => {
  const args = parseRemediateArgs(["--apply", "--include-cps-5005"]);
  assert.equal(args.apply, true);
  assert.equal(args.includeCps, true);
  assert.deepEqual(args.clearOfferIds, [WRONG_B2B_OFFER_ID, CPS_OFFER_ID]);
});

test("requireStuckRows > given a non-array payload > then throws", () => {
  assert.throws(
    () => requireStuckRows({ rows: { reservation_id: "x" } }),
    (error) => error.code === "STUCK_LIST_SHAPE",
  );
  assert.deepEqual(requireStuckRows({ rows: [] }), []);
});

test("requireClearBatchSize > given more than MAX_CLEAR_BATCH > then throws", () => {
  const ids = Array.from({ length: MAX_CLEAR_BATCH + 1 }, (_, i) => String(i));
  assert.throws(
    () => requireClearBatchSize(ids),
    (error) => error.code === "CLEAR_BATCH_TOO_LARGE",
  );
  assert.equal(requireClearBatchSize(["a"]).length, 1);
});

test("filterClearableRows > given mixed offers > then defaults drop 5005 and keep 4896", () => {
  const rows = [
    { reservation_id: "a", offer_id: 4896, clearable: true },
    { reservation_id: "b", offer_id: 5005, clearable: true },
    { reservation_id: "c", offer_id: "4896", clearable: true },
    { reservation_id: "d", offer_id: 4896, clearable: false },
    { reservation_id: "e", offer_id: 1111, clearable: true },
  ];
  const filtered = filterClearableRows(rows, [WRONG_B2B_OFFER_ID]);
  assert.deepEqual(
    filtered.map((row) => row.reservation_id),
    ["a", "c"],
  );
});

test("requireApplyConfirmation > given --apply without env > then refuses", () => {
  assert.throws(
    () => requireApplyConfirmation({}),
    (error) =>
      error.code === "CONFIRMATION_REQUIRED" &&
      error.message.includes(CONFIRM_APPLY_VALUE),
  );
});

test("requireApplyConfirmation > given exact confirmation > then accepts", () => {
  requireApplyConfirmation({
    CONFIRM_TIKTOK_SHOP_1525_CLEAR: CONFIRM_APPLY_VALUE,
  });
});

test("resolveApiUrl > given --apply without API_URL > then refuses production default", () => {
  assert.throws(
    () => resolveApiUrl({}, { apply: true }),
    (error) => error.code === "API_URL_REQUIRED",
  );
});

test("resolveApiUrl > given --apply with http or foreign origin > then refuses", () => {
  assert.throws(
    () =>
      resolveApiUrl({ API_URL: "http://api.gogocash.co" }, { apply: true }),
    (error) => error.code === "API_URL_UNTRUSTED",
  );
  assert.throws(
    () =>
      resolveApiUrl(
        { API_URL: "https://evil.example/admin" },
        { apply: true },
      ),
    (error) => error.code === "API_URL_UNTRUSTED",
  );
  assert.throws(
    () =>
      resolveApiUrl(
        { API_URL: "https://user:pass@api.gogocash.co" },
        { apply: true },
      ),
    (error) => error.code === "API_URL_UNTRUSTED",
  );
});

test("resolveApiUrl > given --apply with pinned HTTPS origin > then accepts", () => {
  assert.equal(
    resolveApiUrl({ API_URL: "https://api.gogocash.co/" }, { apply: true }),
    "https://api.gogocash.co",
  );
});

test("resolveApiUrl > given dry-run without API_URL > then uses documented production default", () => {
  assert.equal(resolveApiUrl({}, { apply: false }), "https://api.gogocash.co");
});

test("admin credentials > given --apply with none > then fail-closed", () => {
  assert.throws(
    () => requireAdminCredentialsForApply({}),
    (error) => error.code === "ADMIN_CREDENTIALS_REQUIRED",
  );
});

test("admin credentials > given only ADMIN_EMAIL and ADMIN_PASSWORD > then fail-closed without naming them", () => {
  assert.throws(
    () =>
      requireAdminCredentialsForApply({
        ADMIN_EMAIL: "ops@example.test",
        ADMIN_PASSWORD: "super-secret-password",
      }),
    (error) =>
      error.code === "ADMIN_CREDENTIALS_REQUIRED" &&
      !/ADMIN_EMAIL|ADMIN_PASSWORD/.test(error.message),
  );
});

test("resolveAdminToken > given only email and password > then returns missing and never calls fetch", async () => {
  let called = false;
  const result = await resolveAdminToken({
    env: {
      ADMIN_EMAIL: "ops@example.test",
      ADMIN_PASSWORD: "super-secret-password",
    },
    apiUrl: "https://api.example.test",
    fetchImpl: async () => {
      called = true;
      return {
        ok: true,
        status: 201,
        json: async () => ({ token: "web-access-1" }),
      };
    },
  });
  assert.equal(called, false);
  assert.deepEqual(result, { token: null, source: "missing" });
});

test("resolveAdminToken > given env bearer > then does not call login", async () => {
  let called = false;
  const result = await resolveAdminToken({
    env: { GOGOCASH_ADMIN_ACCESS_TOKEN: "  bearer-1  " },
    apiUrl: "https://api.example.test",
    fetchImpl: async () => {
      called = true;
      return { ok: true, json: async () => ({}) };
    },
  });
  assert.equal(called, false);
  assert.equal(result.token, "bearer-1");
  assert.equal(result.source, "env");
});

test("redactSecrets > given driver text containing env values > then replaces them", () => {
  assert.equal(
    redactSecrets(
      "Mongo failed mongodb://secret-user:secret-pass@host/db token=tok-1-long pw=hunter2x",
      {
        MONGO_URI: "mongodb://secret-user:secret-pass@host/db",
        GOGOCASH_ADMIN_ACCESS_TOKEN: "tok-1-long",
        ADMIN_PASSWORD: "hunter2x",
      },
    ),
    "Mongo failed [MONGO_URI] token=[GOGOCASH_ADMIN_ACCESS_TOKEN] pw=[ADMIN_PASSWORD]",
  );
});

test("summarizeOffer > given preview_url with query > then redacts query", () => {
  const offer = summarizeOffer({
    _id: { toString() { return "oid"; } },
    offer_id: 4896,
    merchant_id: 103742,
    preview_url: "https://shop.tiktok.com/view?click=abc",
    disabled: true,
  });
  assert.equal(offer.preview_url, "https://shop.tiktok.com/view");
  assert.equal(offer.disabled, true);
});

test("audit CLI > given missing MONGO_URI > then exits 1 before connecting", () => {
  const result = runAudit([]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /MONGO_URI is required/);
});

test("remediate CLI > given --apply without confirmation > then exits 1 without Mongo", () => {
  const result = runRemediate(["--apply"], {
    MONGO_URI: "mongodb://127.0.0.1:1/should-not-connect",
    API_URL: "https://api.example.test",
    GOGOCASH_ADMIN_ACCESS_TOKEN: "token",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CONFIRM_TIKTOK_SHOP_1525_CLEAR/);
  assert.doesNotMatch(result.stderr, /ECONNREFUSED|MongoServerError|MongoParseError/);
});

test("remediate CLI > given --apply without admin credentials > then exits 1", () => {
  const result = runRemediate(["--apply"], {
    MONGO_URI: "mongodb://127.0.0.1:1/should-not-connect",
    API_URL: "https://api.gogocash.co",
    CONFIRM_TIKTOK_SHOP_1525_CLEAR: CONFIRM_APPLY_VALUE,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /GOGOCASH_ADMIN_ACCESS_TOKEN|ADMIN_JWT/);
  assert.doesNotMatch(result.stderr, /ADMIN_EMAIL|ADMIN_PASSWORD/);
});

test("remediate CLI > given --apply with only ADMIN_EMAIL and ADMIN_PASSWORD > then exits 1 and names only the token variables", () => {
  const result = runRemediate(["--apply"], {
    API_URL: "https://api.gogocash.co",
    CONFIRM_TIKTOK_SHOP_1525_CLEAR: CONFIRM_APPLY_VALUE,
    ADMIN_EMAIL: "ops@example.test",
    ADMIN_PASSWORD: "super-secret-password",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /GOGOCASH_ADMIN_ACCESS_TOKEN or ADMIN_JWT/);
  assert.doesNotMatch(result.stderr, /ADMIN_EMAIL|ADMIN_PASSWORD/);
  assert.doesNotMatch(result.stdout, /super-secret-password/);
});

test("remediate CLI > given --apply to a foreign API origin > then exits 1", () => {
  const result = runRemediate(["--apply"], {
    MONGO_URI: "mongodb://127.0.0.1:1/should-not-connect",
    API_URL: "https://api.example.test",
    CONFIRM_TIKTOK_SHOP_1525_CLEAR: CONFIRM_APPLY_VALUE,
    GOGOCASH_ADMIN_ACCESS_TOKEN: "token-value-long",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /API_URL origin must be https:\/\/api\.gogocash\.co/);
});

test("delivery suite registers the TikTok Shop #1525 contract", () => {
  const ci = readFileSync(resolve(here, "../../.depot/workflows/ci.yml"), "utf8");
  const prePush = readFileSync(resolve(here, "../../.githooks/pre-push"), "utf8");
  const areas = JSON.parse(
    readFileSync(resolve(here, "../ci/areas.json"), "utf8"),
  );
  const delivery = areas.areas.find((area) => area.id === "delivery");
  assert.match(
    packageJson.scripts["test:delivery-scripts"],
    /scripts\/ops\/tiktok-shop-1525\.test\.mjs/,
  );
  assert.match(ci, /scripts\/ops\/tiktok-shop-1525\*/);
  assert.ok(
    delivery.paths.includes("scripts/ops/tiktok-shop-1525*"),
    "shared delivery area must cover the TikTok Shop #1525 scripts",
  );
  assert.match(prePush, /node scripts\/ci\/touched-areas\.mjs --shell/);
});
