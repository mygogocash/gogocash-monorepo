import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("posthog native config > env and dependencies", () => {
  it("documents EXPO_PUBLIC_POSTHOG_KEY in .env.example for native analytics", () => {
    const envExample = readMobileFile(".env.example");

    expect(envExample).toContain("EXPO_PUBLIC_POSTHOG_KEY=");
    expect(envExample).toContain("EXPO_PUBLIC_POSTHOG_HOST=");
  });

  it("includes posthog-react-native and posthog-js in package.json dependencies", () => {
    const packageJson = JSON.parse(readMobileFile("package.json")) as {
      dependencies?: Record<string, string>;
    };

    expect(packageJson.dependencies?.["posthog-react-native"]).toBeTruthy();
    expect(packageJson.dependencies?.["posthog-js"]).toBeTruthy();
  });

  // PostHog SDK Health: keep RN client on a current minor (dashboard flags 4.57+ as outdated).
  // This guard exists to stop the client FALLING BEHIND, so a forward bump
  // satisfies its intent and only the tracked minor moves. Contrast the
  // react-native-screens pin in expo-go-compatibility.test.ts, which holds a
  // version DOWN after a launch crash and must not be advanced this way.
  it("pins posthog-react-native to a current 4.86.x release", () => {
    const packageJson = JSON.parse(readMobileFile("package.json")) as {
      dependencies?: Record<string, string>;
    };
    const version = packageJson.dependencies?.["posthog-react-native"] ?? "";
    expect(version).toMatch(/^4\.86(\.|$)/);
  });

  // D8: pin posthog-js so session_recording config keys stay verifiable against a major.
  // PostHog SDK Health flags older bands; keep exact pin on current 1.447.x
  // (advanced from 1.438.x on 2026-11-11, and from 1.422.x in the 2026-10-16
  // Wave 1-3 dependency upgrade). posthog-js 1.447.10, posthog-react-native 4.86.0
  // and their @posthog/core 1.67.1, @posthog/types 1.423.0 and
  // @posthog/browser-common 0.10.8 were published on 2026-11-10, inside the
  // 7-day window of .npmrc min-release-age=7. They went in under a one-time
  // exception for exactly those five package names (npm
  // --min-release-age-exclude on one install, no .npmrc change). The lockfile
  // pins them, so npm ci is unaffected, and every other package kept the window.
  it("pins posthog-js to an exact 1.447.x release (no caret)", () => {
    const packageJson = JSON.parse(readMobileFile("package.json")) as {
      dependencies?: Record<string, string>;
    };
    const version = packageJson.dependencies?.["posthog-js"] ?? "";
    expect(version).toMatch(/^1\.447\.\d+$/);
    expect(version.startsWith("^")).toBe(false);
    expect(version.startsWith("~")).toBe(false);
  });

  it("includes expo-application so native SDK can populate $app_version", () => {
    const packageJson = JSON.parse(readMobileFile("package.json")) as {
      dependencies?: Record<string, string>;
    };
    expect(packageJson.dependencies?.["expo-application"]).toBeTruthy();

    const bus = readMobileFile("src/analytics/bus.ts");
    expect(bus).toContain('from "expo-application"');
    expect(bus).toContain("nativeApplicationVersion");
  });

  it("dual-SDK split keeps posthog-react-native out of the web client module", () => {
    const webClient = readMobileFile(
      "src/analytics/createPostHogClient.web.ts",
    );
    const nativeClient = readMobileFile(
      "src/analytics/createPostHogClient.native.ts",
    );
    const contract = readMobileFile("src/analytics/posthogContract.ts");
    const bus = readMobileFile("src/analytics/bus.ts");

    expect(webClient).toMatch(/from ["']posthog-js["']/);
    expect(webClient).not.toMatch(/from ["']posthog-react-native["']/);
    expect(webClient).toContain("disable_session_recording: true");
    expect(webClient).toContain("maskAllInputs: true");
    expect(webClient).toContain("blockSelector: '[data-ph-block=\"true\"]'");
    expect(nativeClient).toMatch(/from ["']posthog-react-native["']/);
    expect(nativeClient).not.toMatch(/from ["']posthog-js["']/);
    // D8: native must never enable session replay.
    expect(nativeClient).not.toMatch(/enableSessionReplay/);
    expect(contract).toContain("PostHogAnalyticsContract");
    expect(contract).toContain("setRoute");
    expect(contract).toContain("setConsent");
    // bus must stay vendor-free (contract claim + blanked-beta guard).
    expect(bus).not.toMatch(/from ["']posthog-(js|react-native)["']/);
  });

  it("wires SessionReplayGate and DOM ph-block backstops for money fields", () => {
    const appProviders = readMobileFile("src/providers/AppProviders.tsx");
    const gateWeb = readMobileFile("src/analytics/SessionReplayGate.web.tsx");
    const gateNative = readMobileFile(
      "src/analytics/SessionReplayGate.native.tsx",
    );
    const moneyScreen = readMobileFile(
      "src/screens/CustomerMoneyActionScreen.tsx",
    );

    expect(appProviders).toContain("SessionReplayGate");
    expect(gateWeb).toContain("usePathname");
    expect(gateWeb).toContain("startSessionRecording");
    expect(gateWeb).toContain("stopSessionRecording");
    expect(gateWeb).toContain("consent.session_replay");
    expect(gateWeb).not.toMatch(/location\.pathname/);
    expect(gateNative).not.toMatch(/startSessionRecording/);
    expect(gateNative).not.toMatch(/from ["']posthog-/);
    expect(moneyScreen).toContain('dataSet={{ phBlock: "true" }}');
  });

  it("wires PostHogRoot through the crash-fenced client factory (no provider on web)", () => {
    const appProviders = readMobileFile("src/providers/AppProviders.tsx");
    const postHogRootWeb = readMobileFile("src/analytics/PostHogRoot.web.tsx");
    const postHogRootNative = readMobileFile(
      "src/analytics/PostHogRoot.native.tsx",
    );
    const observability = readMobileFile("src/observability/client.ts");

    expect(appProviders).toContain("PostHogRoot");
    expect(appProviders).toContain("createPostHogClient(posthogConfig");
    expect(appProviders).not.toContain("apiKey={");
    // AppProviders itself must not import the RN provider (web lifecycle spam).
    expect(appProviders).not.toMatch(
      /import\s*\{[^}]*PostHogProvider[^}]*\}\s*from\s*["']posthog-react-native["']/,
    );
    expect(appProviders).not.toMatch(/from ["']posthog-react-native["']/);
    // PDPA: construction is additionally gated on explicit analytics consent.
    expect(appProviders).toContain("analyticsConsentGranted");
    expect(appProviders).toContain("consent.product_analytics");
    expect(appProviders).toContain("useConsentStore");

    expect(postHogRootWeb).not.toMatch(/from ["']posthog-react-native["']/);
    expect(postHogRootWeb).not.toMatch(/<\s*PostHogProvider\b/);
    expect(postHogRootNative).toMatch(/from ["']posthog-react-native["']/);
    expect(postHogRootNative).toContain("autocapture={false}");
    expect(postHogRootNative).toContain("PostHogSurveyProvider");

    expect(observability).toContain("posthogKey");
    expect(observability).toContain("posthogHost");
  });

  it("includes a posthog storage module so the real native client can initialize", () => {
    const packageJson = JSON.parse(readMobileFile("package.json")) as {
      dependencies?: Record<string, string>;
    };

    expect(
      packageJson.dependencies?.["@react-native-async-storage/async-storage"],
    ).toBeTruthy();
  });

  it("proxies first-party /ingest through app-web nginx (not the Nest API)", () => {
    const nginx = readMobileFile("nginx.conf.template");
    const webClient = readMobileFile(
      "src/analytics/createPostHogClient.web.ts",
    );

    expect(nginx).toMatch(/location\s+\^~\s+\/ingest\/static\//);
    expect(nginx).toContain("us-assets.i.posthog.com");
    expect(nginx).toMatch(/location\s+\^~\s+\/ingest\//);
    expect(nginx).toContain("us.i.posthog.com");
    expect(nginx).toContain("proxy_ssl_server_name on");
    expect(nginx).toMatch(
      /proxy_set_header\s+Host\s+us(-assets)?\.i\.posthog\.com/,
    );

    expect(webClient).toMatch(/api_host:\s*["']\/ingest["']/);
  });

  it.each(["Dockerfile.web", "Dockerfile.web.railway"])(
    "%s creates nginx runtime directories before dropping root",
    (dockerfileName) => {
      const dockerfile = readMobileFile(dockerfileName);
      const mkdir = dockerfile.indexOf(
        "mkdir -p /etc/nginx/templates /var/cache/nginx /var/run",
      );
      const chown = dockerfile.indexOf(
        "chown -R nginx:nginx /etc/nginx/conf.d /etc/nginx/templates /var/cache/nginx /var/run",
      );
      const user = dockerfile.indexOf("USER nginx");

      expect(mkdir).toBeGreaterThan(-1);
      expect(chown).toBeGreaterThan(mkdir);
      expect(user).toBeGreaterThan(chown);
    },
  );

  it("caps /ingest body size at 1m and rate-limits per IP for SDK batching (PH-0.2)", () => {
    const nginx = readMobileFile("nginx.conf.template");

    expect(nginx).toMatch(
      /limit_req_zone\s+\$binary_remote_addr\s+zone=posthog_ingest:\d+m\s+rate=\d+r\/s\s*;/,
    );

    const ingestStatic = nginx.match(
      /location\s+\^~\s+\/ingest\/static\/\s*\{([\s\S]*?)\n\s*\}/,
    );
    const ingest = nginx.match(
      /location\s+\^~\s+\/ingest\/\s*\{([\s\S]*?)\n\s*\}/,
    );
    expect(ingestStatic?.[1]).toMatch(/client_max_body_size\s+1m\s*;/);
    expect(ingest?.[1]).toMatch(/client_max_body_size\s+1m\s*;/);
    expect(ingestStatic?.[1]).toMatch(
      /limit_req\s+zone=posthog_ingest\s+burst=\d+/,
    );
    expect(ingest?.[1]).toMatch(/limit_req\s+zone=posthog_ingest\s+burst=\d+/);

    // Storm hardening: must not keep the previous 64m open relay budget.
    expect(nginx).not.toMatch(/client_max_body_size\s+64m\s*;/);
  });

  it("drops the member's cookies and the page address from every /ingest request (#4941)", () => {
    // The app sends Referrer-Policy strict-origin-when-cross-origin, so a
    // same-origin /ingest call carries the full page URL (sign-in codes
    // included) as Referer, and every app-origin cookie rides along. Both are
    // cleared (an origin built from the client-controlled Host header is not used).
    const nginx = readMobileFile("nginx.conf.template");
    const blocks = {
      "/ingest/static/": nginx.match(
        /location\s+\^~\s+\/ingest\/static\/\s*\{([\s\S]*?)\n\s*\}/,
      )?.[1],
      "/ingest/": nginx.match(
        /location\s+\^~\s+\/ingest\/\s*\{([\s\S]*?)\n\s*\}/,
      )?.[1],
    };
    for (const [selector, body] of Object.entries(blocks)) {
      expect(body, selector).toMatch(/proxy_set_header\s+Cookie\s+""\s*;/);
      expect(body, selector).toMatch(/proxy_set_header\s+Referer\s+""\s*;/);
    }
  });

  it("privacy-policy nginx redirect > stays relative (no :8080 absolute Location behind Railway)", () => {
    // Without absolute_redirect off, nginx turns `return 301 /privacy-notice`
    // into Location: http://host:8080/privacy-notice — broken on the public edge.
    const nginx = readMobileFile("nginx.conf.template");
    expect(nginx).toMatch(/absolute_redirect\s+off\s*;/);
    expect(nginx).toMatch(
      /location\s+=\s+\/privacy-policy\s*\{[^}]*return\s+301\s+\/privacy-notice\s*;/s,
    );
  });
});
