import assert from "node:assert/strict";
import test from "node:test";

import {
  buildReleaseEnvelope,
  renderReleaseSummary,
} from "./release-envelope.mjs";

const SHA = "a".repeat(40);
const BASE = {
  phase: "deploy",
  environment: "preview",
  service: "gogocash-api",
  repository: "mygogocash/gogocash-monorepo",
  pullRequest: "1054",
  commitSha: SHA,
  depotRunId: "run_123",
  depotUrl: "https://depot.dev/orgs/example/runs/run_123",
  imageDigest: `sha256:${"b".repeat(64)}`,
  railwayDeploymentId: "8107edff-4b8e-44fc-b43a-04566e847a2a",
  railwayStatus: "success",
  railwayUrl: "https://railway.com/project/example",
  acceptanceStatus: "passed",
  posthogUrl: "https://us.posthog.com/project/214303",
  rollbackTarget: "c".repeat(40),
  githubUrl:
    "https://github.com/mygogocash/gogocash-monorepo/commit/" +
    "a".repeat(40),
};

test("builds one deterministic, PII-free envelope keyed by environment and SHA", () => {
  const envelope = buildReleaseEnvelope({
    ...BASE,
    ignoredSecret: "must-not-appear",
  });

  assert.equal(envelope.schema_version, 1);
  assert.equal(envelope.dedupe_key, `preview:${"a".repeat(40)}`);
  assert.equal(envelope.pull_request, 1054);
  assert.equal(envelope.image.digest, BASE.imageDigest);
  assert.equal(JSON.stringify(envelope).includes("must-not-appear"), false);
  assert.deepEqual(Object.keys(envelope), [
    "schema_version",
    "dedupe_key",
    "phase",
    "environment",
    "service",
    "repository",
    "pull_request",
    "commit_sha",
    "depot",
    "image",
    "railway",
    "cloudflare",
    "acceptance",
    "posthog",
    "rollback_target",
    "github_url",
  ]);
});

test("supports partial build-phase evidence without inventing deployment state", () => {
  const envelope = buildReleaseEnvelope({
    phase: "build",
    environment: "production",
    service: "app-web",
    repository: "mygogocash/gogocash-monorepo",
    commitSha: "d".repeat(40),
  });

  assert.equal(envelope.pull_request, null);
  assert.equal(envelope.image.digest, null);
  assert.equal(envelope.railway.deployment_id, null);
  assert.equal(envelope.railway.status, null);
  assert.equal(envelope.acceptance.status, null);
});

test("never attests passed acceptance without exact successful Cloudflare or Railway identity", () => {
  assert.throws(
    () =>
      buildReleaseEnvelope({
        phase: "acceptance",
        environment: "production",
        service: "platform",
        repository: "mygogocash/gogocash-monorepo",
        commitSha: SHA,
        acceptanceStatus: "passed",
      }),
    /exact successful Cloudflare or Railway deployment/,
  );

  assert.doesNotThrow(() =>
    buildReleaseEnvelope({
      phase: "acceptance",
      environment: "production",
      service: "gogocash-api",
      repository: "mygogocash/gogocash-monorepo",
      commitSha: SHA,
      railwayDeploymentId: "deploy-123",
      railwayStatus: "success",
      acceptanceStatus: "passed",
    }),
  );

  const cfEnvelope = buildReleaseEnvelope({
    phase: "acceptance",
    environment: "production",
    service: "platform",
    repository: "mygogocash/gogocash-monorepo",
    commitSha: SHA,
    cloudflareDeploymentId: "30fbcf648d431638e550ab588ee21d0810219398",
    cloudflareStatus: "success",
    acceptanceStatus: "passed",
  });
  assert.equal(
    cfEnvelope.cloudflare.deployment_id,
    "30fbcf648d431638e550ab588ee21d0810219398",
  );
  assert.equal(cfEnvelope.cloudflare.status, "success");
  assert.match(
    renderReleaseSummary(cfEnvelope).join("\n"),
    /Cloudflare: `30fbcf648d431638e550ab588ee21d0810219398` \(success\)/,
  );
});

test("rejects untrusted URLs and newline injection", () => {
  assert.throws(
    () => buildReleaseEnvelope({ ...BASE, depotUrl: "https://evil.example/x" }),
    /trusted HTTPS URL/,
  );
  assert.throws(
    () => buildReleaseEnvelope({ ...BASE, service: "api\n@channel" }),
    /missing or unsafe/,
  );
  assert.throws(
    () => buildReleaseEnvelope({ ...BASE, commitSha: "abc123" }),
    /missing or unsafe/,
  );
});

test("renders compact release evidence without arbitrary message content", () => {
  const envelope = buildReleaseEnvelope(BASE);
  const summary = renderReleaseSummary(envelope).join("\n");

  assert.match(summary, /GoGoCash deploy: preview\/gogocash-api/);
  assert.match(summary, /Pull request: #1054/);
  assert.match(summary, /Image digest: `sha256:/);
  assert.match(summary, /Acceptance: \*\*passed\*\*/);
  assert.match(summary, /\[PostHog\]\(https:\/\/us\.posthog\.com/);
  assert.doesNotMatch(summary, /email|phone|distinct_id|financial/i);
});
