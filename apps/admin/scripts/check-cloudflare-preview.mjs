import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const adminRoot = fileURLToPath(new URL("../", import.meta.url));
// Candidate metadata inspected in the published tag, not installed here.
// Refresh this comparison when selecting a different adapter release.
const adapterCandidate = "1.20.7";
const candidateSource =
  "https://github.com/opennextjs/opennextjs-cloudflare/blob/%40opennextjs/cloudflare%401.20.7/packages/cloudflare/package.json";

// Source-only triage. Never load .env files, inspect credentials, install
// packages, start servers, or call a hosting API. This cannot certify workerd.
export function inspectCloudflarePreview(root = adminRoot) {
  const read = (path) => readFileSync(resolve(root, path), "utf8");
  const manifest = JSON.parse(read("package.json"));
  const dependencies = {
    ...manifest.dependencies,
    ...manifest.devDependencies,
  };
  const nextVersion = /^(\d+)\.(\d+)\.(\d+)$/.exec(dependencies.next ?? "");
  const [major, minor, patch] = nextVersion?.slice(1).map(Number) ?? [];
  // The candidate peer range is >=15.5.26 <16 || >=16.3.6. This spike
  // deliberately evaluates the app's pinned Next 16 line only.
  const nextCompatible =
    major === 16 && (minor > 3 || (minor === 3 && patch >= 6));
  const auth = read("src/app/api/auth/[...nextauth]/route.ts");
  const bff = read("src/app/api/backend/[...path]/route.ts");
  const dynamic = (source) =>
    /export const dynamic\s*=\s*["']force-dynamic["']/.test(source);
  // Preview D2: sign-in and the BFF reach the API only over a service binding
  // the preview config declares: the synthetic API Worker (the fallback) or,
  // since D2 phase 2, the gateway's AdminUpstream entrypoint.
  const workerConfig = read("wrangler.preview.jsonc");
  const syntheticBinding =
    /"binding"\s*:\s*"ADMIN_SYNTHETIC_API"/.test(workerConfig) &&
    /"service"\s*:\s*"gogocash-admin-synthetic-api-preview"/.test(workerConfig);
  // D2 phase 2: a real-data binding must target the gateway's AdminUpstream
  // entrypoint. A plain service binding also has `forward` as an RPC stub, so
  // a missing entrypoint would only show per call, as a 500.
  const realBinding =
    /\{[^{}]*"binding"\s*:\s*"ADMIN_API_UPSTREAM"[^{}]*\}/.exec(
      workerConfig,
    )?.[0];
  const realBindingTargetsEntrypoint =
    realBinding === undefined ||
    /"entrypoint"\s*:\s*"AdminUpstream"/.test(realBinding);
  const bindingOnlyUpstream =
    existsSync(resolve(root, "src/lib/adminWorkersUpstream.ts")) &&
    /const forwardedIp = req\?\.headers\?\.\["cf-connecting-ip"\];\s*const workers = resolveWorkersUpstream\(\s*globalThis,\s*process\.env,\s*Array\.isArray\(forwardedIp\) \? null : forwardedIp,?\s*\)/.test(
      auth,
    ) &&
    /loginThroughWorkersUpstream\(/.test(auth) &&
    /inProcessMockPasswordAllowed\(workers,/.test(auth) &&
    /resolveBackendTransport\(\s*globalThis,\s*process\.env,\s*request\.headers\.get\("cf-connecting-ip"\),?\s*\)/.test(
      bff,
    ) &&
    /fetchImpl:\s*upstream\.fetchImpl/.test(bff);
  const checks = [
    {
      id: "next-version",
      status: nextCompatible ? "source-compatible" : "blocked",
      detail: `Declared Next.js version: ${dependencies.next}. The reviewed OpenNext ${adapterCandidate} candidate requires Next >=16.3.6 on this major; a version change needs lockfile and runtime verification.`,
      source: candidateSource,
    },
    {
      id: "node-proxy",
      status: "pending",
      detail: existsSync(resolve(root, "src/proxy.ts"))
        ? "Next 16 proxy.ts uses Node. OpenNext 1.20.7 has an experimental, maintainer-unsupported bundler; preserve the authentication/RBAC gate and test it unchanged on workerd first."
        : "Re-review the authentication/RBAC gate: the Node proxy baseline is absent. Source inspection cannot prove equivalent runtime protection.",
      source:
        "https://github.com/opennextjs/opennextjs-cloudflare/blob/%40opennextjs/cloudflare%401.20.7/packages/cloudflare/src/cli/build/open-next/bundle-node-middleware.ts",
    },
    {
      id: "adapter-toolchain",
      status:
        dependencies["@opennextjs/cloudflare"] === adapterCandidate &&
        dependencies.wrangler
          ? "pending"
          : "blocked",
      detail:
        "The candidate OpenNext and a compatible pinned Wrangler must both be reviewed and installed with separate authorization. A declaration alone does not prove a build; refresh the source spike for a different adapter candidate.",
    },
    {
      id: "dynamic-auth-and-bff",
      status: dynamic(auth) && dynamic(bff) ? "source-compatible" : "blocked",
      detail:
        "Auth and BFF route handlers must remain dynamic. NextAuth encryption, cookies, SSR and cross-session cache isolation still need workerd/browser proof.",
    },
    {
      id: "worker-upstream",
      status: !realBindingTargetsEntrypoint
        ? "blocked"
        : (syntheticBinding || realBinding !== undefined) && bindingOnlyUpstream
          ? "source-compatible"
          : "pending",
      detail:
        "Workers cannot resolve Railway private DNS. Sign-in and the BFF use only a service binding and fail closed without it: ADMIN_API_UPSTREAM to the gateway's AdminUpstream entrypoint (D2 phase 2, real preview data) or ADMIN_SYNTHETIC_API to the synthetic API Worker (D2, fixtures). Never reuse the non-Railway public-URL fallback as a security decision.",
    },
    {
      id: "uploads-assets-and-cache",
      status: "pending",
      detail:
        "Prove a 32 MiB multipart round trip and 413 above the ceiling in workerd, isolate memory, static chunks/fonts, Images behavior, and no shared caching of sessions or admin data.",
    },
    {
      id: "workerd-acceptance",
      status: "pending",
      detail:
        "Build, bundle size, runtime/browser acceptance, Access protection and rollback receipts have not been supplied. Source checks never establish deployment readiness.",
    },
  ];
  return {
    schema: "gogocash-admin-cloudflare-source-spike/v1",
    status: checks.some((check) => check.status === "blocked")
      ? "blocked"
      : "unverified",
    deploymentReady: false,
    checks,
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    console.log(JSON.stringify(inspectCloudflarePreview(), null, 2));
    // Fail closed, including when only runtime evidence is outstanding.
    process.exitCode = 2;
  } catch {
    console.error(
      "Cloudflare source preflight could not inspect the admin source.",
    );
    process.exitCode = 1;
  }
}
