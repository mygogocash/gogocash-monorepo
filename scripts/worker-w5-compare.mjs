#!/usr/bin/env node

/**
 * Customer web W.5 before/after comparison & rollback parity verifier (#6452).
 *
 * Uses Node built-in `fetch` only (with `redirect: "manual"` so redirects and
 * exact Location headers are inspected directly). Never logs cookies, auth
 * headers, or credentials.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const COMMIT_RE = /^[0-9a-fA-F._-]{7,64}$/;
const WORKER_COMMIT_HEADER = "x-gogocash-worker-commit";
const RAILWAY_REQUEST_ID_HEADER = "x-railway-request-id";
const EXPECTED_ORIGINS = new Set(["worker", "railway"]);

const CAPTURED_HEADERS = [
  "content-type",
  "x-content-type-options",
  "x-frame-options",
  "referrer-policy",
  "content-security-policy",
  "cache-control",
  "location",
  "cf-ray",
  WORKER_COMMIT_HEADER,
  RAILWAY_REQUEST_ID_HEADER,
];

const PAGE_REQUIRED_SECURITY_HEADERS = [
  "x-content-type-options",
  "referrer-policy",
  "content-security-policy",
  "content-type",
];

/**
 * Canonical 11-route probe matrix covering pages, manifests, well-known files,
 * Shop SSR/OG, proxy endpoints, source-map blocking, and open-redirect defense.
 */
export const CANONICAL_PROBES = [
  {
    path: "/",
    kind: "page",
    requiredHeaders: PAGE_REQUIRED_SECURITY_HEADERS,
    compareHeaders: [
      "x-content-type-options",
      "x-frame-options",
      "referrer-policy",
      "content-security-policy",
    ],
    forbid5xx: true,
  },
  {
    path: "/env-manifest.json",
    kind: "env-manifest",
    requiredHeaders: ["content-type"],
    requireJsonContentType: true,
    forbid5xx: true,
  },
  {
    path: "/robots.txt",
    kind: "exact-file",
    requiredHeaders: ["x-content-type-options", "content-type"],
    compareHeaders: ["x-content-type-options"],
    forbid5xx: true,
  },
  {
    path: "/sitemap.xml",
    kind: "exact-file",
    requiredHeaders: ["x-content-type-options", "content-type"],
    compareHeaders: ["x-content-type-options"],
    forbid5xx: true,
  },
  {
    path: "/.well-known/apple-app-site-association",
    kind: "exact-file",
    requiredHeaders: ["x-content-type-options", "content-type"],
    requireJsonContentType: true,
    forbidRedirect: true,
    forbid5xx: true,
  },
  {
    path: "/.well-known/assetlinks.json",
    kind: "exact-file",
    requiredHeaders: ["x-content-type-options", "content-type"],
    requireJsonContentType: true,
    forbidRedirect: true,
    forbid5xx: true,
  },
  {
    path: "/shop/shopee-th",
    kind: "shop-page",
    requiredHeaders: ["content-type"],
    compareHeaders: ["x-content-type-options", "referrer-policy"],
    forbid5xx: true,
  },
  {
    path: "/ingest/static/array.js",
    kind: "proxy-asset",
    requiredHeaders: ["content-type"],
    allowProxyUpgradeFrom403To200Js: true,
    forbid5xx: true,
  },
  {
    path: "/__/auth/handler",
    kind: "proxy-auth",
    requiredHeaders: [],
    compareHeaders: ["x-content-type-options"],
    requireCacheControlToken: "no-store",
    forbid5xx: true,
  },
  {
    path: "/nonexistent-source.js.map",
    kind: "source-map-guard",
    requiredHeaders: [],
    forbid200: true,
    forbidJsonContentType: true,
    skipErrorMediaTypeParity: true,
    forbid5xx: true,
  },
  {
    path: "/%5Cgogocash.co@evil.example/",
    kind: "open-redirect-guard",
    requiredHeaders: [],
    forbidEvilRedirect: "evil.example",
    forbid5xx: true,
  },
];

function validateOriginUrl(originUrl) {
  if (typeof originUrl !== "string" || originUrl.length === 0) {
    throw new Error("Invalid origin URL: empty value");
  }
  let parsed;
  try {
    parsed = new URL(originUrl);
  } catch {
    throw new Error(`Invalid origin URL: ${originUrl}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Invalid origin URL protocol: ${parsed.protocol}`);
  }
  return parsed.origin;
}

function validateOptionalCommit(expectedCommit) {
  if (expectedCommit === undefined) return undefined;
  if (typeof expectedCommit !== "string" || !COMMIT_RE.test(expectedCommit)) {
    throw new Error(
      "Invalid --expected-commit: must match [0-9a-fA-F._-]{7,64}",
    );
  }
  return expectedCommit;
}

function validateOptionalExpectedOrigin(expectedOrigin) {
  if (expectedOrigin === undefined) return undefined;
  if (!EXPECTED_ORIGINS.has(expectedOrigin)) {
    throw new Error(
      `Invalid --expected-origin: expected one of worker, railway (got ${expectedOrigin})`,
    );
  }
  return expectedOrigin;
}

function mediaTypeOf(contentType) {
  if (typeof contentType !== "string" || contentType.length === 0) return "";
  return contentType.split(";")[0].trim().toLowerCase();
}

function isJsonContentType(contentType) {
  return /\bapplication\/json\b|\+json\b/i.test(contentType ?? "");
}

function commitMatchesManifest(foundCommit, expectedCommit) {
  if (typeof foundCommit !== "string" || foundCommit.length === 0) {
    return false;
  }
  if (foundCommit === expectedCommit) return true;
  return (
    expectedCommit.length >= 12 && foundCommit === expectedCommit.slice(0, 12)
  );
}

function extractHeaders(headers) {
  const out = {};
  for (const name of CAPTURED_HEADERS) {
    const val = headers.get(name);
    if (val !== null) {
      out[name] = val;
    }
  }
  return out;
}

async function runSingleProbe(baseOrigin, spec, fetchImpl) {
  const url = `${baseOrigin}${spec.path}`;
  const response = await fetchImpl(url, { redirect: "manual" });
  const headers = extractHeaders(response.headers);
  const contentType = headers["content-type"] ?? "";

  let manifestCommit = null;
  let manifestParseError = null;
  if (
    spec.kind === "env-manifest" &&
    response.status >= 200 &&
    response.status < 300
  ) {
    if (isJsonContentType(contentType)) {
      try {
        const body = await response.json();
        manifestCommit = typeof body?.commit === "string" ? body.commit : null;
      } catch {
        manifestParseError = "invalid JSON body";
      }
    } else {
      manifestParseError = `non-JSON content-type: ${contentType || "missing"}`;
    }
  }

  return {
    path: spec.path,
    kind: spec.kind,
    status: response.status,
    contentType,
    mediaType: mediaTypeOf(contentType),
    location: headers.location ?? null,
    headers,
    manifestCommit,
    manifestParseError,
  };
}

/**
 * Capture a baseline snapshot across all 11 canonical customer-web probes.
 */
export async function captureOriginBaseline({
  originUrl,
  fetchImpl = fetch,
} = {}) {
  const baseOrigin = validateOriginUrl(originUrl);
  const probes = [];
  for (const spec of CANONICAL_PROBES) {
    probes.push(await runSingleProbe(baseOrigin, spec, fetchImpl));
  }
  const root = probes.find((p) => p.path === "/");
  return {
    schema: 1,
    capturedAt: new Date().toISOString(),
    originUrl: baseOrigin,
    originHeaders: {
      [WORKER_COMMIT_HEADER]: root?.headers[WORKER_COMMIT_HEADER] ?? null,
      [RAILWAY_REQUEST_ID_HEADER]:
        root?.headers[RAILWAY_REQUEST_ID_HEADER] ?? null,
      "cf-ray": root?.headers["cf-ray"] ?? null,
    },
    probes,
  };
}

function evaluateCandidateGuards(
  spec,
  candidateProbe,
  baseOrigin,
  expectedCommit,
  mismatches,
) {
  if (spec.forbid5xx && candidateProbe.status >= 500) {
    mismatches.push(
      `${spec.path}: upstream/server 5xx status ${candidateProbe.status}`,
    );
  }
  if (
    spec.forbidRedirect &&
    candidateProbe.status >= 300 &&
    candidateProbe.status < 400
  ) {
    mismatches.push(
      `${spec.path}: unexpected redirect status ${candidateProbe.status}`,
    );
  }
  if (spec.forbid200 && candidateProbe.status === 200) {
    mismatches.push(`${spec.path}: exposed source map / unexpected HTTP 200`);
  }
  if (
    spec.forbidJsonContentType &&
    isJsonContentType(candidateProbe.contentType)
  ) {
    mismatches.push(
      `${spec.path}: exposed source map JSON content-type (${candidateProbe.contentType})`,
    );
  }
  if (spec.requireJsonContentType && candidateProbe.status < 400) {
    if (!isJsonContentType(candidateProbe.contentType)) {
      mismatches.push(
        `${spec.path}: expected JSON content-type, got ${candidateProbe.contentType || "missing"}`,
      );
    }
  }
  if (spec.kind === "env-manifest") {
    if (candidateProbe.manifestParseError) {
      mismatches.push(`${spec.path}: ${candidateProbe.manifestParseError}`);
    } else if (
      expectedCommit !== undefined &&
      !commitMatchesManifest(candidateProbe.manifestCommit, expectedCommit)
    ) {
      mismatches.push(
        `env-manifest.json commit mismatch: expected ${expectedCommit} (or 12-char prefix), got ${candidateProbe.manifestCommit ?? "missing"}`,
      );
    }
  }
  for (const headerName of spec.requiredHeaders ?? []) {
    if (!candidateProbe.headers[headerName]) {
      mismatches.push(`${spec.path}: missing required header ${headerName}`);
    }
  }
  if (
    spec.allowProxyUpgradeFrom403To200Js &&
    candidateProbe.status === 200 &&
    !/\bjavascript\b/i.test(candidateProbe.mediaType)
  ) {
    mismatches.push(
      `${spec.path}: expected javascript content-type on HTTP 200, got ${candidateProbe.mediaType || "missing"}`,
    );
  }
  if (spec.requireCacheControlToken) {
    const rawCacheControl = candidateProbe.headers["cache-control"] ?? "";
    const directives = rawCacheControl
      .split(",")
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean);
    if (!directives.includes(spec.requireCacheControlToken.toLowerCase())) {
      mismatches.push(
        `${spec.path}: cache-control missing required directive ${spec.requireCacheControlToken} (got ${JSON.stringify(rawCacheControl || null)})`,
      );
    }
  }
  if (spec.forbidEvilRedirect && candidateProbe.location) {
    const rawLoc = candidateProbe.location;
    let pointsOutside = rawLoc.toLowerCase().includes(spec.forbidEvilRedirect);
    if (!pointsOutside) {
      try {
        const resolved = new URL(rawLoc, baseOrigin);
        if (resolved.origin !== baseOrigin) {
          pointsOutside = true;
        }
      } catch {
        pointsOutside = true;
      }
    }
    if (pointsOutside) {
      mismatches.push(
        `${spec.path}: open redirect detected in Location header (${rawLoc})`,
      );
    }
  }
}

function evaluateParityAndOriginProof({
  baselineProbes,
  candidateSnapshot,
  expectedOrigin,
  expectedCommit,
}) {
  const mismatches = [];
  const notes = [];
  const baselineByPath = new Map(baselineProbes.map((p) => [p.path, p]));
  const specByPath = new Map(CANONICAL_PROBES.map((s) => [s.path, s]));

  for (const candidateProbe of candidateSnapshot.probes) {
    const spec = specByPath.get(candidateProbe.path);
    const refProbe = baselineByPath.get(candidateProbe.path);
    if (!spec) continue;

    evaluateCandidateGuards(
      spec,
      candidateProbe,
      candidateSnapshot.originUrl,
      expectedCommit,
      mismatches,
    );

    if (refProbe) {
      const upgraded403To200Js =
        Boolean(spec.allowProxyUpgradeFrom403To200Js) &&
        refProbe.status === 403 &&
        candidateProbe.status === 200 &&
        /\bjavascript\b/i.test(candidateProbe.mediaType);

      if (upgraded403To200Js) {
        notes.push(
          `${candidateProbe.path}: allowed proxy upgrade 403 -> 200 (${candidateProbe.mediaType})`,
        );
      } else {
        if (candidateProbe.status !== refProbe.status) {
          mismatches.push(
            `${candidateProbe.path}: status mismatch (reference ${refProbe.status} vs candidate ${candidateProbe.status})`,
          );
        }
        const skipErrorMediaType =
          Boolean(spec.skipErrorMediaTypeParity) &&
          refProbe.status >= 400 &&
          refProbe.status < 500 &&
          candidateProbe.status === refProbe.status;
        if (
          !skipErrorMediaType &&
          refProbe.mediaType &&
          candidateProbe.mediaType &&
          refProbe.mediaType !== candidateProbe.mediaType
        ) {
          mismatches.push(
            `${candidateProbe.path}: content-type mismatch (reference ${refProbe.mediaType} vs candidate ${candidateProbe.mediaType})`,
          );
        }
      }
      for (const h of spec.compareHeaders ?? []) {
        const refVal = refProbe.headers?.[h];
        const candVal = candidateProbe.headers?.[h];
        if (refVal !== undefined && refVal !== candVal) {
          mismatches.push(
            `${candidateProbe.path}: header ${h} mismatch (reference ${JSON.stringify(refVal)} vs candidate ${JSON.stringify(candVal ?? null)})`,
          );
        }
      }
    }
  }

  const root = candidateSnapshot.probes.find((p) => p.path === "/");
  const workerCommit = root?.headers[WORKER_COMMIT_HEADER] ?? null;
  const railwayRequestId = root?.headers[RAILWAY_REQUEST_ID_HEADER] ?? null;

  if (expectedOrigin === "worker") {
    if (!workerCommit) {
      mismatches.push(
        `/: missing ${WORKER_COMMIT_HEADER} header for expectedOrigin=worker`,
      );
    } else if (
      expectedCommit !== undefined &&
      workerCommit !== expectedCommit
    ) {
      mismatches.push(
        `/: Worker commit mismatch (expected ${expectedCommit}, got ${workerCommit})`,
      );
    }
  } else if (expectedOrigin === "railway") {
    if (!railwayRequestId) {
      mismatches.push(
        `/: missing ${RAILWAY_REQUEST_ID_HEADER} header for expectedOrigin=railway`,
      );
    }
    if (workerCommit) {
      mismatches.push(
        `/: unexpected ${WORKER_COMMIT_HEADER} (${workerCommit}) while expecting Railway origin`,
      );
    }
  } else if (
    expectedCommit !== undefined &&
    workerCommit !== null &&
    workerCommit !== expectedCommit
  ) {
    mismatches.push(
      `/: Worker commit mismatch (expected ${expectedCommit}, got ${workerCommit})`,
    );
  }

  return {
    ok: mismatches.length === 0,
    originUrl: candidateSnapshot.originUrl,
    expectedOrigin: expectedOrigin ?? null,
    expectedCommit: expectedCommit ?? null,
    originProof: {
      workerCommit,
      railwayRequestId,
      cfRay: root?.headers["cf-ray"] ?? null,
    },
    mismatches,
    notes,
    probes: candidateSnapshot.probes,
  };
}

/**
 * Compare a previously captured baseline JSON against a live candidate origin.
 */
export async function compareBaselineToOrigin({
  baseline,
  originUrl,
  expectedOrigin,
  expectedCommit,
  fetchImpl = fetch,
} = {}) {
  if (!baseline || !Array.isArray(baseline.probes)) {
    throw new Error("Invalid baseline: missing probes array");
  }
  const validatedOrigin = validateOptionalExpectedOrigin(expectedOrigin);
  const validatedCommit = validateOptionalCommit(expectedCommit);
  const candidateSnapshot = await captureOriginBaseline({
    originUrl,
    fetchImpl,
  });

  return evaluateParityAndOriginProof({
    baselineProbes: baseline.probes,
    candidateSnapshot,
    expectedOrigin: validatedOrigin,
    expectedCommit: validatedCommit,
  });
}

/**
 * Compare a live reference origin against a live candidate origin side by side.
 */
export async function compareLivePair({
  referenceUrl,
  candidateUrl,
  expectedOrigin,
  expectedCommit,
  fetchImpl = fetch,
} = {}) {
  const validatedOrigin = validateOptionalExpectedOrigin(expectedOrigin);
  const validatedCommit = validateOptionalCommit(expectedCommit);
  const [referenceSnapshot, candidateSnapshot] = await Promise.all([
    captureOriginBaseline({ originUrl: referenceUrl, fetchImpl }),
    captureOriginBaseline({ originUrl: candidateUrl, fetchImpl }),
  ]);

  const result = evaluateParityAndOriginProof({
    baselineProbes: referenceSnapshot.probes,
    candidateSnapshot,
    expectedOrigin: validatedOrigin,
    expectedCommit: validatedCommit,
  });

  return {
    ...result,
    referenceUrl: referenceSnapshot.originUrl,
  };
}

export function parseCliArgs(argv) {
  const options = {
    mode: undefined,
    originUrl: undefined,
    outPath: undefined,
    baselinePath: undefined,
    referenceUrl: undefined,
    candidateUrl: undefined,
    expectedOrigin: undefined,
    expectedCommit: undefined,
  };

  function nextValue(flag, index) {
    const val = argv[index];
    if (typeof val !== "string" || val.length === 0 || val.startsWith("--")) {
      throw new Error(`Missing value for CLI flag: ${flag}`);
    }
    return val;
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--capture-baseline") {
      options.mode = "capture-baseline";
    } else if (arg === "--compare") {
      options.mode = "compare";
    } else if (arg === "--live-pair") {
      options.mode = "live-pair";
    } else if (arg === "--origin") {
      options.originUrl = nextValue(arg, ++i);
    } else if (arg === "--out") {
      options.outPath = nextValue(arg, ++i);
    } else if (arg === "--baseline") {
      options.baselinePath = nextValue(arg, ++i);
    } else if (arg === "--reference") {
      options.referenceUrl = nextValue(arg, ++i);
    } else if (arg === "--candidate") {
      options.candidateUrl = nextValue(arg, ++i);
    } else if (arg === "--expected-origin") {
      options.expectedOrigin = validateOptionalExpectedOrigin(
        nextValue(arg, ++i),
      );
    } else if (arg === "--expected-commit") {
      options.expectedCommit = validateOptionalCommit(nextValue(arg, ++i));
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  return options;
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  if (!cli.mode) {
    throw new Error(
      "Specify one mode: --capture-baseline, --compare, or --live-pair",
    );
  }

  if (cli.mode === "capture-baseline") {
    if (!cli.outPath) {
      throw new Error("--capture-baseline requires --out <path>");
    }
    const baseline = await captureOriginBaseline({ originUrl: cli.originUrl });
    const resolvedOut = path.resolve(cli.outPath);
    mkdirSync(path.dirname(resolvedOut), { recursive: true });
    writeFileSync(resolvedOut, `${JSON.stringify(baseline, null, 2)}\n`);
    console.log(
      JSON.stringify(
        {
          ok: true,
          mode: "capture-baseline",
          originUrl: baseline.originUrl,
          outPath: resolvedOut,
          probeCount: baseline.probes.length,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (cli.mode === "compare") {
    if (!cli.baselinePath) {
      throw new Error("--compare requires --baseline <path>");
    }
    const baseline = JSON.parse(
      readFileSync(path.resolve(cli.baselinePath), "utf8"),
    );
    const result = await compareBaselineToOrigin({
      baseline,
      originUrl: cli.originUrl,
      expectedOrigin: cli.expectedOrigin,
      expectedCommit: cli.expectedCommit,
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) {
      process.exitCode = 1;
    }
    return;
  }

  const result = await compareLivePair({
    referenceUrl: cli.referenceUrl,
    candidateUrl: cli.candidateUrl,
    expectedOrigin: cli.expectedOrigin,
    expectedCommit: cli.expectedCommit,
  });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) {
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
