import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(resolve(repoRoot, path), "utf8");

function declaredArgs(dockerfile) {
  return [...dockerfile.matchAll(/^ARG ([A-Z0-9_]+)/gm)].map(
    (match) => match[1],
  );
}

test("Railway web image strips maps without BuildKit secret mounts", () => {
  const dockerfile = read("apps/app/Dockerfile.web.railway");

  assert.match(dockerfile, /npm run export:web -w @gogocash\/mobile/);
  // Railway exports WITHOUT maps. The switch is the env var export:web reads,
  // not a trailing `-- --source-maps`, which npm would append to the LAST
  // command of the chain (the route-stamping step) rather than to expo.
  assert.doesNotMatch(dockerfile, /WEB_EXPORT_SOURCE_MAPS/);
  assert.doesNotMatch(dockerfile, /^RUN[^\n]*--source-maps/m);
  // Railway Metal rejects RUN --mount=type=secret at parse time.
  assert.doesNotMatch(dockerfile, /--mount=type=secret/);
  assert.doesNotMatch(dockerfile, /^RUN --mount=type=secret/m);
  assert.doesNotMatch(dockerfile, /^# syntax=docker\/dockerfile:/m);
  assert.doesNotMatch(dockerfile, /@posthog\/cli/);
  assert.doesNotMatch(dockerfile, /POSTHOG_CLI_/);
  assert.doesNotMatch(dockerfile, /^ARG POSTHOG_SOURCEMAP_CACHE_BUST/m);
  assert.match(dockerfile, /find .* -name '\*\.map' -delete/);
  assert.match(
    dockerfile,
    /COPY --from=build \/app\/apps\/app\/dist \/usr\/share\/nginx\/html/,
  );
  assert.match(
    dockerfile,
    /Railway's Dockerfile builder does not enable BuildKit/,
  );
  assert.doesNotMatch(dockerfile, /ARG POSTHOG_CLI_API_KEY/);
  assert.doesNotMatch(dockerfile, /ENV POSTHOG_CLI_API_KEY/);
  // Preview/production healthy runtime: envsubst must run as root.
  assert.doesNotMatch(dockerfile, /^USER nginx/m);
});

test("Depot web image generates, injects, uploads, then removes exact source maps", () => {
  const dockerfile = read("apps/app/Dockerfile.web.depot");

  assert.match(
    dockerfile,
    /apt-get install --yes --no-install-recommends ca-certificates/,
  );
  assert.match(
    dockerfile,
    /WEB_EXPORT_SOURCE_MAPS=1 npm run export:web -w @gogocash\/mobile$/m,
  );
  assert.match(dockerfile, /--mount=type=secret,id=POSTHOG_CLI_API_KEY/);
  assert.match(dockerfile, /--mount=type=secret,id=POSTHOG_CLI_PROJECT_ID/);
  assert.match(dockerfile, /@posthog\/cli@0\.9\.1 sourcemap inject/);
  assert.match(dockerfile, /@posthog\/cli@0\.9\.1 sourcemap upload/);
  assert.match(dockerfile, /--release-name gogocash-app-web/);
  assert.match(dockerfile, /--release-version "\$RAILWAY_GIT_COMMIT_SHA"/);
  assert.match(dockerfile, /secret_count=0/);
  assert.match(dockerfile, /ARG POSTHOG_SOURCEMAP_CACHE_BUST=direct-build/);
  assert.match(dockerfile, /ARG REQUIRE_POSTHOG_SOURCEMAPS=0/);
  assert.match(dockerfile, /test -n "\$POSTHOG_SOURCEMAP_CACHE_BUST"/);
  assert.match(dockerfile, /if \[ "\$secret_count" -eq 3 \]/);
  assert.match(dockerfile, /elif \[ "\$secret_count" -ne 0 \]/);
  assert.match(dockerfile, /credential mounts are partially configured/);
  assert.match(
    dockerfile,
    /REQUIRE_POSTHOG_SOURCEMAPS" = "1"[\s\S]*deploy-lane credentials are required/,
  );
  assert.match(dockerfile, /cache-warm\/local credentials are not configured/);
  assert.match(dockerfile, /find .* -name '\*\.map' -delete/);
  assert.match(
    dockerfile,
    /COPY --from=build \/app\/apps\/app\/dist \/usr\/share\/nginx\/html/,
  );
  assert.doesNotMatch(dockerfile, /ARG POSTHOG_CLI_API_KEY/);
  assert.doesNotMatch(dockerfile, /ENV POSTHOG_CLI_API_KEY/);

  const caBundle = dockerfile.indexOf("ca-certificates");
  const inject = dockerfile.indexOf("sourcemap inject");
  const upload = dockerfile.indexOf("sourcemap upload");
  const remove = dockerfile.indexOf("-name '*.map' -delete");
  const copy = dockerfile.indexOf("COPY --from=build");
  assert.ok(
    caBundle > -1 &&
      caBundle < inject &&
      inject < upload &&
      upload < remove &&
      remove < copy,
  );
});

test("export:web hands --source-maps to expo, not to the route-stamping tail", () => {
  // Regression guard. `npm run X -- --flag` appends to the END of the script
  // string, so when export:web grew a `&& node scripts/finalize-web-routes.mjs`
  // tail, the Dockerfile's trailing `-- --source-maps` started landing on the
  // stamping script — which ignores unknown argv — and expo silently emitted
  // zero maps. The Dockerfile text was unchanged, so a grep-only assertion
  // stayed green. Assert the mechanism instead.
  const script = JSON.parse(read("apps/app/package.json")).scripts[
    "export:web"
  ];

  const flag = script.indexOf("${WEB_EXPORT_SOURCE_MAPS:+--source-maps}");
  const expo = script.indexOf("expo export --platform web");
  const stamp = script.indexOf("node scripts/finalize-web-routes.mjs");

  assert.ok(expo > -1, "export:web must run the expo web export");
  assert.ok(stamp > -1, "export:web must stamp the per-route shells");
  assert.ok(
    flag > expo && flag < stamp,
    "the --source-maps switch must sit on the expo command, before the stamping step",
  );
  // And nothing may reintroduce the trailing-argv form.
  assert.doesNotMatch(
    read("apps/app/Dockerfile.web.depot"),
    /npm run export:web[^\n]*-- --source-maps/,
  );
});

test("Railway and Depot Dockerfiles declare the same EXPO_PUBLIC_* ARG set", () => {
  const railwayArgs = declaredArgs(
    read("apps/app/Dockerfile.web.railway"),
  ).filter(
    (name) =>
      name.startsWith("EXPO_PUBLIC_") || name === "RAILWAY_GIT_COMMIT_SHA",
  );
  const depotArgs = declaredArgs(read("apps/app/Dockerfile.web.depot")).filter(
    (name) =>
      name.startsWith("EXPO_PUBLIC_") || name === "RAILWAY_GIT_COMMIT_SHA",
  );

  assert.deepEqual(depotArgs, railwayArgs);
});

test("Depot bake uses the BuildKit Dockerfile; Railway config stays on the classic one", () => {
  const bake = read("docker-bake.hcl");
  const railway = read("apps/app/railway.json");
  const packageJson = JSON.parse(read("package.json"));

  assert.match(bake, /dockerfile\s*=\s*"apps\/app\/Dockerfile\.web\.depot"/);
  assert.doesNotMatch(
    bake,
    /dockerfile\s*=\s*"apps\/app\/Dockerfile\.web\.railway"/,
  );
  assert.match(
    railway,
    /"dockerfilePath":\s*"apps\/app\/Dockerfile\.web\.railway"/,
  );
  assert.match(
    packageJson.scripts["depot:build:app-web"],
    /Dockerfile\.web\.depot/,
  );
});

test("Depot passes PostHog credentials only as BuildKit secrets on deploy targets", () => {
  const bake = read("docker-bake.hcl");
  const workflow = read(".depot/workflows/images.yml");

  for (const target of ["app-web-preview", "app-web-production"]) {
    const start = bake.indexOf(`target "${target}"`);
    assert.notEqual(start, -1);
    const end = bake.indexOf("\ntarget ", start + 1);
    const block = bake.slice(start, end === -1 ? undefined : end);
    for (const id of [
      "POSTHOG_CLI_API_KEY",
      "POSTHOG_CLI_PROJECT_ID",
      "POSTHOG_CLI_HOST",
    ]) {
      assert.match(
        block,
        new RegExp(`type\\s*=\\s*"env"[\\s\\S]*id\\s*=\\s*"${id}"`),
      );
    }
    assert.match(
      block,
      /POSTHOG_SOURCEMAP_CACHE_BUST\s*=\s*"\$\{POSTHOG_SOURCEMAP_CACHE_BUST\}"/,
    );
  }

  const cacheStart = bake.indexOf('target "app-web"');
  const cacheEnd = bake.indexOf("\ntarget ", cacheStart + 1);
  assert.doesNotMatch(bake.slice(cacheStart, cacheEnd), /POSTHOG_CLI_API_KEY/);

  assert.match(
    workflow,
    /POSTHOG_CLI_API_KEY:\s*\$\{\{\s*secrets\.POSTHOG_CLI_API_KEY\s*\}\}/,
  );
  assert.match(
    workflow,
    /POSTHOG_CLI_PROJECT_ID:\s*\$\{\{\s*secrets\.POSTHOG_CLI_PROJECT_ID\s*\}\}/,
  );
  assert.match(
    workflow,
    /POSTHOG_CLI_HOST:\s*\$\{\{\s*secrets\.POSTHOG_CLI_HOST\s*\}\}/,
  );
  assert.match(workflow, /INPUT_LANE:\s*\$\{\{\s*inputs\.lane\s*\}\}/);
  assert.match(workflow, /lane="\$INPUT_LANE"/);
  assert.match(workflow, /\[\s*"\$REF"\s*!=\s*"refs\/heads\/\$lane"\s*\]/);
  assert.match(
    workflow,
    /POSTHOG_SOURCEMAP_CACHE_BUST:\s*\$\{\{\s*github\.run_id\s*\}\}-\$\{\{\s*github\.run_attempt\s*\}\}/,
  );
  assert.match(workflow, /Require scoped PostHog source-map credentials/);
  assert.match(workflow, /configured.*-ne 3/s);
  assert.match(workflow, /POSTHOG_CLI_HOST.*https:\/\/us\.posthog\.com/s);
  assert.match(workflow, /exact-image-refs\.tsv/);
  assert.doesNotMatch(workflow, /POSTHOG_CLI_API_KEY.*build-args/);

  for (const target of ["app-web-preview", "app-web-production"]) {
    const start = bake.indexOf(`target "${target}"`);
    const end = bake.indexOf("\ntarget ", start + 1);
    assert.match(
      bake.slice(start, end === -1 ? undefined : end),
      /REQUIRE_POSTHOG_SOURCEMAPS\s*=\s*"1"/,
    );
  }
});

test("Depot cache warm has a public Firebase helper fallback while deploy lanes override it", () => {
  const bake = read("docker-bake.hcl");
  const cacheStart = bake.indexOf('target "app-web"');
  const cacheEnd = bake.indexOf("\ntarget ", cacheStart + 1);
  const cacheBlock = bake.slice(cacheStart, cacheEnd);

  assert.match(
    cacheBlock,
    /EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN\s*=\s*"gogocash-7518f\.firebaseapp\.com"/,
  );

  for (const target of ["app-web-preview", "app-web-production"]) {
    const start = bake.indexOf(`target "${target}"`);
    assert.notEqual(start, -1);
    const end = bake.indexOf("\ntarget ", start + 1);
    const block = bake.slice(start, end === -1 ? undefined : end);
    assert.match(
      block,
      /EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN\s*=\s*"\$\{EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN\}"/,
    );
    assert.doesNotMatch(block, /gogocash-7518f\.firebaseapp\.com/);
  }
});

test("source-map contracts are part of the local and Depot delivery gates", () => {
  const packageJson = JSON.parse(read("package.json"));
  const workflow = read(".depot/workflows/ci.yml");
  const prePush = read(".githooks/pre-push");
  const workflowDeliveryStart = workflow.indexOf("\n            delivery:");
  const workflowDeliveryEnd = workflow.indexOf(
    "\n            workflows:",
    workflowDeliveryStart,
  );
  const workflowDelivery = workflow.slice(
    workflowDeliveryStart,
    workflowDeliveryEnd,
  );
  const prePushDeliveryStart = prePush.indexOf("\nDELIVERY_SCRIPTS=0");
  const prePushDeliveryEnd = prePush.indexOf(
    "\n\nKNOWLEDGE=0",
    prePushDeliveryStart,
  );
  const prePushDelivery = prePush.slice(
    prePushDeliveryStart,
    prePushDeliveryEnd,
  );

  assert.match(
    packageJson.scripts["test:delivery-scripts"],
    /scripts\/posthog-web-sourcemaps\.test\.mjs/,
  );
  assert.match(
    packageJson.scripts["test:delivery-scripts"],
    /scripts\/probe-public-sourcemaps\.test\.mjs/,
  );
  for (const expectedPath of [
    "package.json",
    ".githooks/pre-push",
    ".depot/workflows/ci.yml",
    ".depot/workflows/devsecops.yml",
    ".depot/workflows/pre-deploy-verify.yml",
    "scripts/posthog-web-sourcemaps.test.mjs",
    "scripts/probe-public-sourcemaps.mjs",
    "scripts/probe-public-sourcemaps.test.mjs",
    "apps/app/Dockerfile.web.railway",
    "apps/app/Dockerfile.web.depot",
    "apps/app/nginx.conf.template",
    "docker-bake.hcl",
    ".depot/workflows/images.yml",
    "docs/posthog-web-sourcemaps.md",
  ]) {
    assert.match(
      workflowDelivery,
      new RegExp(`^\\s+- '${expectedPath.replaceAll(".", "\\.")}'\\s*$`, "m"),
    );
  }
  for (const expectedPattern of [
    String.raw`\^package\\\.json\$`,
    String.raw`\^\\\.githooks/pre-push\$`,
    String.raw`\^\\\.depot/workflows/ci\\\.yml\$`,
    String.raw`\^\\\.depot/workflows/devsecops\\\.yml\$`,
    String.raw`\^\\\.depot/workflows/pre-deploy-verify\\\.yml\$`,
    String.raw`\^scripts/posthog-web-sourcemaps\\\.test\\\.mjs\$`,
    String.raw`\^scripts/probe-public-sourcemaps\\\.mjs\$`,
    String.raw`\^scripts/probe-public-sourcemaps\\\.test\\\.mjs\$`,
    String.raw`\^apps/app/Dockerfile\\\.web\\\.railway\$`,
    String.raw`\^apps/app/Dockerfile\\\.web\\\.depot\$`,
    String.raw`\^apps/app/nginx\\\.conf\\\.template\$`,
    String.raw`\^docker-bake\\\.hcl\$`,
    String.raw`\^\\\.depot/workflows/images\\\.yml\$`,
    String.raw`\^docs/posthog-web-sourcemaps\\\.md\$`,
  ]) {
    assert.match(
      prePushDelivery,
      new RegExp(
        `^touched '${expectedPattern}' && DELIVERY_SCRIPTS=1\\s*$`,
        "m",
      ),
    );
  }
});

test("the hard live probe runs after production acceptance and on the scheduled security lane", () => {
  const preDeploy = read(".depot/workflows/pre-deploy-verify.yml");
  const devsecops = read(".depot/workflows/devsecops.yml");

  assert.match(
    preDeploy,
    /node scripts\/probe-public-sourcemaps\.mjs --receipt release-evidence\/public-sourcemaps\.md/,
  );
  assert.match(
    preDeploy,
    /Hard-gate public source maps \(production\)[\s\S]*?CF_ACCESS_CLIENT_ID:[\s\S]*?probe-public-sourcemaps\.mjs/,
  );
  assert.match(
    preDeploy,
    /steps\.env\.outputs\.lane == 'production'.*steps\.acceptance\.outcome == 'success'/,
  );
  assert.match(devsecops, /schedule:\s*\n\s*# Weekly/m);
  assert.match(
    devsecops,
    /node scripts\/probe-public-sourcemaps\.mjs --receipt release-evidence\/public-sourcemaps\.md/,
  );
  assert.match(
    devsecops,
    /github\.event_name == 'schedule'.*github\.event_name == 'workflow_dispatch'/,
  );
  assert.match(
    devsecops,
    /Upload scheduled source-map evidence[\s\S]*uses: actions\/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7\.0\.1/,
  );
});

test("runbook pins the exact-artifact and provider-console acceptance boundary", () => {
  const runbook = read("docs/posthog-web-sourcemaps.md");

  assert.match(runbook, /exact injected GHCR image/i);
  assert.match(runbook, /Railway.*Docker Image/i);
  assert.match(runbook, /error_tracking:write/);
  assert.match(runbook, /organization:read/);
  assert.match(runbook, /PREVIEW_PUBLIC_BUILD_CONFIG_JSON/);
  assert.match(runbook, /PRODUCTION_PUBLIC_BUILD_CONFIG_JSON/);
  assert.match(
    runbook,
    /fingerprint and configured key names, never the values/i,
  );
  assert.match(runbook, /only direct cache-warm\/local builds/i);
  assert.match(runbook, /missing\s+or partial configuration fails closed/i);
  assert.match(runbook, /workflow-attempt nonce/i);
  assert.match(runbook, /symbol sets/i);
  assert.match(runbook, /chunkId/);
  assert.match(runbook, /must not be public/i);
  assert.match(runbook, /Dockerfile\.web\.depot/);
  assert.match(runbook, /Dockerfile\.web\.railway/);
  assert.match(runbook, /does not enable BuildKit/i);

  const cutover = read("docs/depot-railway-image-cutover.md");
  assert.match(cutover, /@sha256/i);
  assert.match(
    cutover,
    /Never configure\s+Railway from the floating `:preview` tag/i,
  );
  assert.match(cutover, /production-exact-image-refs\.tsv/);
  assert.match(cutover, /sole `gogocash-app-web` row/i);
  assert.match(
    cutover,
    /API, admin, and backup\s+remain on their existing lanes/i,
  );
});

test("customer nginx returns 404 for every .map before the SPA try_files fallback", () => {
  const nginx = read("apps/app/nginx.conf.template");
  const mapLoc = nginx.search(/location\s+~\*?\s+\\?\.map\$\s*\{/);
  const spaLoc = nginx.search(/location\s+\/\s*\{/);

  assert.notEqual(mapLoc, -1, "nginx must declare an explicit .map location");
  assert.notEqual(spaLoc, -1, "SPA location / must remain");
  assert.ok(
    mapLoc < spaLoc,
    ".map → 404 location must appear before location / try_files fallback",
  );

  const mapBlockEnd = nginx.indexOf("}", mapLoc);
  const mapBlock = nginx.slice(
    mapLoc,
    mapBlockEnd === -1 ? undefined : mapBlockEnd,
  );
  assert.match(mapBlock, /return\s+404\s*;/);

  assert.match(nginx, /location\s+\/_expo\s*\/\s*\{/);
  assert.match(nginx, /location\s+\/assets\s*\/\s*\{/);
  assert.match(nginx, /Cache-Control "public, immutable"/);
});
