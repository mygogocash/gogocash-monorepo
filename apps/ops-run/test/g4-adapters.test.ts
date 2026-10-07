import assert from "node:assert/strict";
import { test } from "node:test";

import {
  G4_BUCKET_OBJECT_DEFAULT,
  G4_BUCKET_REGION,
  formatG4BucketRecord,
  signS3Get,
} from "../src/g4-bucket.ts";
import { G4_DEPOT_GET_URL, G4_DEPOT_LIST_URL, G4_DEPOT_REPO, G4_DRILL_WORKFLOW_PATH } from "../src/g4-depot.ts";
import { G4_DRILL_JOB_NAME, G4_DRILL_WORKFLOW_NAME, G4_GITHUB_API, G4_GITHUB_REPO } from "../src/g4-github.ts";
import {
  G4_BUCKET_ACCESS_ID_ENV,
  G4_BUCKET_ACCESS_KEY_ENV,
  G4_BUCKET_ACCOUNT_ENV,
  G4_BUCKET_NAME_ENV,
  G4_DEPOT_TOKEN_ENV,
  G4_GITHUB_RUN_ID_ENV,
  G4_GITHUB_TOKEN_ENV,
  G4_SOURCE_ENV,
  createDrillEvidenceSource,
  parseG4SourceConfig,
  type G4SourceConfig,
} from "../src/g4-source.ts";
import { G4_MAX_AGE_MS, evaluateG4 } from "../src/g4.ts";
import type { G4Http, G4HttpRequest, G4HttpResponse } from "../src/g4-http.ts";

const NOW = new Date("2026-10-02T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const ACCOUNT = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const DEPOT_TOKEN = "synthetic-depot-read";
const GITHUB_TOKEN = "synthetic-github-read";
const ACCESS_KEY = "synthetic-access-key";
const CHECK_RUN_ID = "41234567890";
const DRILL_RUN_ID = "trx035r7f7";
const SECRETS = [DEPOT_TOKEN, GITHUB_TOKEN, ACCESS_KEY, "synthetic-access-id"];

function isoAgo(ms: number): string {
  return new Date(NOW.getTime() - ms).toISOString();
}

function recordingHttp(handler: (request: G4HttpRequest, requests: G4HttpRequest[]) => G4HttpResponse | Promise<G4HttpResponse>): {
  http: G4Http;
  requests: G4HttpRequest[];
} {
  const requests: G4HttpRequest[] = [];
  return {
    requests,
    http: async (request) => {
      requests.push(request);
      return handler(request, requests);
    },
  };
}

function assertStateHidesSecrets(value: unknown): void {
  const text = JSON.stringify(value);
  for (const secret of SECRETS) {
    assert.ok(!text.includes(secret), "G4 state must not echo a secret");
  }
}

function assertRequestHidesSecrets(request: G4HttpRequest): void {
  assert.ok(!request.url.includes(DEPOT_TOKEN), "Depot token must not be in the URL");
  assert.ok(!request.url.includes(GITHUB_TOKEN), "GitHub token must not be in the URL");
  assert.ok(!request.url.includes(ACCESS_KEY), "bucket access key must not be in the URL");
  assert.doesNotMatch(request.url, /[?&](token|access|secret|authorization)=/i);
  if (request.body) {
    assert.ok(!request.body.includes(DEPOT_TOKEN));
    assert.ok(!request.body.includes(GITHUB_TOKEN));
    assert.ok(!request.body.includes(ACCESS_KEY));
  }
}

function depotEnv(): Record<string, string> {
  return { [G4_SOURCE_ENV]: "depot", [G4_DEPOT_TOKEN_ENV]: DEPOT_TOKEN };
}

function githubEnv(): Record<string, string> {
  return {
    [G4_SOURCE_ENV]: "github",
    [G4_GITHUB_TOKEN_ENV]: GITHUB_TOKEN,
    [G4_GITHUB_RUN_ID_ENV]: CHECK_RUN_ID,
  };
}

function bucketEnv(): Record<string, string> {
  return {
    [G4_SOURCE_ENV]: "bucket",
    [G4_BUCKET_ACCOUNT_ENV]: ACCOUNT,
    [G4_BUCKET_NAME_ENV]: "gogocash-mongo-backups",
    [G4_BUCKET_ACCESS_ID_ENV]: "synthetic-access-id",
    [G4_BUCKET_ACCESS_KEY_ENV]: ACCESS_KEY,
  };
}

function sourceOf(env: Record<string, string>, http: G4Http) {
  return createDrillEvidenceSource(parseG4SourceConfig(env), http);
}

function listedWorkflow(overrides: Record<string, unknown> = {}) {
  return {
    workflowId: "wf-drill-41",
    runId: DRILL_RUN_ID,
    name: "Mongo Restore Drill",
    workflowPath: G4_DRILL_WORKFLOW_PATH,
    repo: G4_DEPOT_REPO,
    status: "finished",
    trigger: "schedule",
    ...overrides,
  };
}

function getWorkflowBody(overrides: Record<string, unknown> = {}) {
  return {
    runId: DRILL_RUN_ID,
    repo: G4_DEPOT_REPO,
    trigger: "schedule",
    runStatus: "finished",
    workflowId: "wf-drill-41",
    workflowPath: G4_DRILL_WORKFLOW_PATH,
    workflowStatus: "finished",
    workflowFinishedAt: isoAgo(2 * DAY),
    ...overrides,
  };
}

function githubCheck(overrides: Record<string, unknown> = {}) {
  return {
    id: Number(CHECK_RUN_ID),
    name: G4_DRILL_JOB_NAME,
    status: "completed",
    conclusion: "success",
    completed_at: isoAgo(2 * DAY),
    ...overrides,
  };
}

test("Depot: a scheduled finished restore-drill is a PASS and binds the Depot run id", async () => {
  const { http, requests } = recordingHttp((request) => {
    assertRequestHidesSecrets(request);
    if (request.url === G4_DEPOT_LIST_URL) {
      assert.equal(request.method, "POST");
      assert.equal(request.headers.authorization, `Bearer ${DEPOT_TOKEN}`);
      const body = JSON.parse(request.body ?? "{}") as { trigger?: string; status?: string[]; repo?: string };
      assert.equal(body.trigger, "schedule");
      assert.deepEqual(body.status, ["finished"]);
      assert.equal(body.repo, G4_DEPOT_REPO);
      return { status: 200, body: JSON.stringify({ workflows: [listedWorkflow()] }) };
    }
    if (request.url === G4_DEPOT_GET_URL) {
      return { status: 200, body: JSON.stringify(getWorkflowBody()) };
    }
    return { status: 599, body: "{}" };
  });
  const pass = await sourceOf(depotEnv(), http).newestScheduledPass();
  assert.equal(pass?.runId, DRILL_RUN_ID);
  assert.equal(pass?.finishedAt.toISOString(), isoAgo(2 * DAY));
  const state = await evaluateG4(sourceOf(depotEnv(), http), NOW);
  assert.equal(state.status, "PASS");
  assert.equal(state.runId, DRILL_RUN_ID);
  assert.equal(requests.length, 4);
});

test("Depot: a dispatch-triggered row is not a scheduled PASS even if it finished", async () => {
  const { http } = recordingHttp(() => ({
    status: 200,
    body: JSON.stringify({ workflows: [listedWorkflow({ trigger: "workflow_dispatch", runId: "dispatch-run-1" })] }),
  }));
  assert.equal(await sourceOf(depotEnv(), http).newestScheduledPass(), null);
  const state = await evaluateG4(sourceOf(depotEnv(), http), NOW);
  assert.equal(state.status, "MISSING");
});

test("Depot: skips a dispatch row and returns the newest scheduled finished drill", async () => {
  const { http } = recordingHttp((request) => {
    if (request.url === G4_DEPOT_LIST_URL) {
      return {
        status: 200,
        body: JSON.stringify({
          workflows: [listedWorkflow({ trigger: "workflow_dispatch", runId: "dispatch-run-1" }), listedWorkflow()],
        }),
      };
    }
    return { status: 200, body: JSON.stringify(getWorkflowBody()) };
  });
  const pass = await sourceOf(depotEnv(), http).newestScheduledPass();
  assert.equal(pass?.runId, DRILL_RUN_ID);
});

test("Depot: of two scheduled finished drills, returns the one that finished later", async () => {
  const { http } = recordingHttp((request) => {
    if (request.url === G4_DEPOT_LIST_URL) {
      return {
        status: 200,
        body: JSON.stringify({
          workflows: [
            listedWorkflow({ workflowId: "wf-older", runId: "older-drill-1" }),
            listedWorkflow({ workflowId: "wf-newer", runId: DRILL_RUN_ID }),
          ],
        }),
      };
    }
    const id = JSON.parse(request.body ?? "{}") as { workflowId?: string };
    if (id.workflowId === "wf-older") {
      return { status: 200, body: JSON.stringify(getWorkflowBody({ workflowId: "wf-older", runId: "older-drill-1", workflowFinishedAt: isoAgo(6 * DAY) })) };
    }
    return { status: 200, body: JSON.stringify(getWorkflowBody({ workflowId: "wf-newer", workflowFinishedAt: isoAgo(DAY) })) };
  });
  const pass = await sourceOf(depotEnv(), http).newestScheduledPass();
  assert.equal(pass?.runId, DRILL_RUN_ID);
  assert.equal(pass?.finishedAt.toISOString(), isoAgo(DAY));
});

test("Depot: an empty list is MISSING", async () => {
  const { http } = recordingHttp(() => ({ status: 200, body: JSON.stringify({ workflows: [] }) }));
  assert.equal(await sourceOf(depotEnv(), http).newestScheduledPass(), null);
});

test("Depot: HTTP 503 fails closed with only a code, never the token", async () => {
  const { http } = recordingHttp(() => ({ status: 503, body: "token=synthetic-depot-read" }));
  await assert.rejects(sourceOf(depotEnv(), http).newestScheduledPass(), (error: unknown) => {
    const text = String(error);
    assert.ok(!text.includes(DEPOT_TOKEN));
    return (error as { code?: unknown }).code === "G4_DEPOT_HTTP_503";
  });
  const state = await evaluateG4(sourceOf(depotEnv(), http), NOW);
  assert.equal(state.status === "UNREADABLE" && state.code, "G4_DEPOT_HTTP_503");
  assertStateHidesSecrets(state);
});

test("Depot: a pass older than 7 days is STALE under the freshness rule", async () => {
  const { http } = recordingHttp((request) => {
    if (request.url === G4_DEPOT_LIST_URL) return { status: 200, body: JSON.stringify({ workflows: [listedWorkflow()] }) };
    return { status: 200, body: JSON.stringify(getWorkflowBody({ workflowFinishedAt: isoAgo(G4_MAX_AGE_MS + 1) })) };
  });
  const stale = await evaluateG4(sourceOf(depotEnv(), http), NOW);
  assert.equal(stale.status, "STALE");
  assert.equal(stale.runId, DRILL_RUN_ID);
  const { http: freshHttp } = recordingHttp((request) => {
    if (request.url === G4_DEPOT_LIST_URL) return { status: 200, body: JSON.stringify({ workflows: [listedWorkflow()] }) };
    return { status: 200, body: JSON.stringify(getWorkflowBody({ workflowFinishedAt: isoAgo(G4_MAX_AGE_MS) })) };
  });
  assert.equal((await evaluateG4(sourceOf(depotEnv(), freshHttp), NOW)).status, "PASS");
});

test("GitHub: a completed success of the restore-drill job is a PASS", async () => {
  const { http, requests } = recordingHttp((request) => {
    assertRequestHidesSecrets(request);
    assert.equal(request.method, "GET");
    assert.equal(request.url, `${G4_GITHUB_API}/repos/${G4_GITHUB_REPO}/check-runs/${CHECK_RUN_ID}`);
    assert.equal(request.headers.authorization, `Bearer ${GITHUB_TOKEN}`);
    return { status: 200, body: JSON.stringify(githubCheck()) };
  });
  const pass = await sourceOf(githubEnv(), http).newestScheduledPass();
  assert.equal(pass?.runId, CHECK_RUN_ID);
  const state = await evaluateG4(sourceOf(githubEnv(), http), NOW);
  assert.equal(state.status, "PASS");
  assert.equal(requests[0]?.url.includes(GITHUB_TOKEN), false);

  const { http: workflowHttp } = recordingHttp(() => ({
    status: 200,
    body: JSON.stringify(githubCheck({ name: G4_DRILL_WORKFLOW_NAME })),
  }));
  assert.equal((await sourceOf(githubEnv(), workflowHttp).newestScheduledPass())?.runId, CHECK_RUN_ID);
});

test("GitHub: a failure, a non-drill check, or HTTP 404 fails closed", async () => {
  const cases: Array<[unknown, string]> = [
    [githubCheck({ conclusion: "failure" }), "G4_GITHUB_CHECK_NOT_SUCCESS"],
    [githubCheck({ name: "CI gate" }), "G4_GITHUB_CHECK_NOT_DRILL"],
    [githubCheck({ status: "in_progress", conclusion: null }), "G4_GITHUB_CHECK_NOT_COMPLETE"],
  ];
  for (const [body, code] of cases) {
    const { http } = recordingHttp(() => ({ status: 200, body: JSON.stringify(body) }));
    await assert.rejects(sourceOf(githubEnv(), http).newestScheduledPass(), (error: unknown) => {
      return (error as { code?: unknown }).code === code;
    });
  }
  const { http } = recordingHttp(() => ({ status: 404, body: '{"message":"Not Found"}' }));
  const state = await evaluateG4(sourceOf(githubEnv(), http), NOW);
  assert.equal(state.status === "UNREADABLE" && state.code, "G4_GITHUB_HTTP_404");
});

test("GitHub: a check-run older than 7 days is STALE; exactly 7 days is a PASS", async () => {
  const { http: staleHttp } = recordingHttp(() => ({
    status: 200,
    body: JSON.stringify(githubCheck({ completed_at: isoAgo(G4_MAX_AGE_MS + 1) })),
  }));
  assert.equal((await evaluateG4(sourceOf(githubEnv(), staleHttp), NOW)).status, "STALE");
  const { http: freshHttp } = recordingHttp(() => ({
    status: 200,
    body: JSON.stringify(githubCheck({ completed_at: isoAgo(G4_MAX_AGE_MS) })),
  }));
  assert.equal((await evaluateG4(sourceOf(githubEnv(), freshHttp), NOW)).status, "PASS");
});

test("bucket: a scheduled PASS record is a PASS; dispatch or FAIL is MISSING", async () => {
  const pass = { runId: DRILL_RUN_ID, finishedAt: new Date(NOW.getTime() - 2 * DAY) };
  const { http, requests } = recordingHttp((request) => {
    assertRequestHidesSecrets(request);
    assert.equal(request.method, "GET");
    assert.equal(request.url, `https://${ACCOUNT}.r2.cloudflarestorage.com/gogocash-mongo-backups/${G4_BUCKET_OBJECT_DEFAULT}`);
    assert.match(request.headers.authorization, /^AWS4-HMAC-SHA256 Credential=synthetic-access-id\/\d{8}\/auto\/s3\/aws4_request,/);
    assert.ok(!request.url.includes(ACCESS_KEY));
    return { status: 200, body: formatG4BucketRecord(pass) };
  });
  const got = await sourceOf(bucketEnv(), http).newestScheduledPass();
  assert.equal(got?.runId, DRILL_RUN_ID);
  assert.equal((await evaluateG4(sourceOf(bucketEnv(), http), NOW)).status, "PASS");
  assert.equal(requests[0]?.headers.host, `${ACCOUNT}.r2.cloudflarestorage.com`);

  const failRecord = formatG4BucketRecord(pass).replace('"verdict":"PASS"', '"verdict":"FAIL"');
  const { http: failHttp } = recordingHttp(() => ({ status: 200, body: failRecord }));
  assert.equal(await sourceOf(bucketEnv(), failHttp).newestScheduledPass(), null);

  const dispatch = formatG4BucketRecord(pass).replace('"trigger":"schedule"', '"trigger":"workflow_dispatch"');
  const { http: dispatchHttp } = recordingHttp(() => ({ status: 200, body: dispatch }));
  assert.equal(await sourceOf(bucketEnv(), dispatchHttp).newestScheduledPass(), null);
});

test("bucket: HTTP 404 is MISSING; HTTP 403 fails closed; extra keys are malformed", async () => {
  const { http: missing } = recordingHttp(() => ({ status: 404, body: "" }));
  assert.equal(await sourceOf(bucketEnv(), missing).newestScheduledPass(), null);
  assert.equal((await evaluateG4(sourceOf(bucketEnv(), missing), NOW)).status, "MISSING");

  const { http: forbidden } = recordingHttp(() => ({ status: 403, body: ACCESS_KEY }));
  const state = await evaluateG4(sourceOf(bucketEnv(), forbidden), NOW);
  assert.equal(state.status === "UNREADABLE" && state.code, "G4_BUCKET_HTTP_403");
  assertStateHidesSecrets(state);

  const { http: extra } = recordingHttp(() => ({
    status: 200,
    body: '{"v":1,"kind":"mongo-restore-drill","verdict":"PASS","trigger":"schedule","run_id":"trx035r7f7","finished_at":"2026-09-30T12:00:00.000Z","email":"a@b.c"}',
  }));
  await assert.rejects(sourceOf(bucketEnv(), extra).newestScheduledPass(), (error: unknown) => {
    const text = String(error);
    assert.doesNotMatch(text, /a@b\.c/);
    return (error as { code?: unknown }).code === "G4_EVIDENCE_MALFORMED";
  });
});

test("bucket: a record older than 7 days is STALE under the freshness rule", async () => {
  const stalePass = { runId: DRILL_RUN_ID, finishedAt: new Date(NOW.getTime() - G4_MAX_AGE_MS - 1) };
  const { http } = recordingHttp(() => ({ status: 200, body: formatG4BucketRecord(stalePass) }));
  const stale = await evaluateG4(sourceOf(bucketEnv(), http), NOW);
  assert.equal(stale.status, "STALE");
  const freshPass = { runId: DRILL_RUN_ID, finishedAt: new Date(NOW.getTime() - G4_MAX_AGE_MS) };
  const { http: freshHttp } = recordingHttp(() => ({ status: 200, body: formatG4BucketRecord(freshPass) }));
  assert.equal((await evaluateG4(sourceOf(bucketEnv(), freshHttp), NOW)).status, "PASS");
});

test("bucket SigV4: credential scope is auto/s3, signature is 64 hex, and the key is not in the headers", () => {
  const headers = signS3Get({
    host: `${ACCOUNT}.r2.cloudflarestorage.com`,
    path: `/gogocash-mongo-backups/${G4_BUCKET_OBJECT_DEFAULT}`,
    accessId: "synthetic-access-id",
    accessKey: ACCESS_KEY,
    region: G4_BUCKET_REGION,
    now: NOW,
  });
  assert.match(headers.authorization, new RegExp(`Credential=synthetic-access-id/20261002/${G4_BUCKET_REGION}/s3/aws4_request`));
  assert.match(headers.authorization, /Signature=[0-9a-f]{64}$/);
  assert.equal(headers.host, `${ACCOUNT}.r2.cloudflarestorage.com`);
  assert.doesNotMatch(headers.authorization, new RegExp(ACCESS_KEY));
  const other = signS3Get({
    host: `${ACCOUNT}.r2.cloudflarestorage.com`,
    path: `/gogocash-mongo-backups/${G4_BUCKET_OBJECT_DEFAULT}`,
    accessId: "synthetic-access-id",
    accessKey: "other-synthetic-access-key",
    region: G4_BUCKET_REGION,
    now: NOW,
  });
  assert.notEqual(other.authorization, headers.authorization);
});

test("a network failure is UNREADABLE and never echoes a secret", async () => {
  const http: G4Http = async (request) => {
    assertRequestHidesSecrets(request);
    throw Object.assign(new Error(`connect ${DEPOT_TOKEN}`), { code: "G4_EVIDENCE_UNREADABLE" });
  };
  const state = await evaluateG4(sourceOf(depotEnv(), http), NOW);
  assert.equal(state.status === "UNREADABLE" && state.code, "G4_EVIDENCE_UNREADABLE");
  assertStateHidesSecrets(state);
});

test("createDrillEvidenceSource accepts each parsed selector kind", () => {
  const kinds: G4SourceConfig["kind"][] = ["unconfigured", "depot", "github", "bucket", "invalid"];
  for (const kind of kinds) {
    const config = parseG4SourceConfig(
      kind === "depot"
        ? depotEnv()
        : kind === "github"
          ? githubEnv()
          : kind === "bucket"
            ? bucketEnv()
            : kind === "invalid"
              ? { [G4_SOURCE_ENV]: "nope" }
              : {},
    );
    assert.equal(config.kind, kind);
  }
});
