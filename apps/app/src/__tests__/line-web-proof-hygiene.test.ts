import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  STEP_UP_BODY_COPY,
  STEP_UP_ERROR_COPY,
  STEP_UP_SUPPORT_COPY,
} from "@mobile/auth/addSignInProof";
import { LINE_WEB_PROOF_PURPOSES } from "@mobile/auth/lineWebProof";
import { translateCopy } from "@mobile/i18n/messages";

// #3670 s3c-1, threat T13: none of the LINE ID token, the proof, the code or a
// phone number is written anywhere. A source scan cannot prove that, but it
// stops the usual ways it breaks: a debug log, an analytics call, a token put
// in storage or a URL, or a read of LINE's access token on the proof path.

const sourceRoot = join(__dirname, "..");
const read = (relativePath: string) =>
  readFileSync(join(sourceRoot, relativePath), "utf8");

const proofFiles = [
  "auth/lineWebProof.ts",
  "auth/lineProofFlow.ts",
  "screens/CustomerLineProofCallbackScreen.tsx",
];

function functionBody(source: string, name: string): string {
  const start = source.search(
    new RegExp(`export (?:async )?function ${name}\\(`),
  );
  expect(start, `${name} should be exported`).toBeGreaterThanOrEqual(0);
  const rest = source.slice(start);
  const end = rest.search(/\n}\n/);
  return rest.slice(0, end + 2);
}

describe("the proof modules write nothing they should not", () => {
  it.each(proofFiles)("%s > no console output and no analytics", (file) => {
    const source = read(file);

    expect(source).not.toMatch(/\bconsole\./);
    expect(source).not.toMatch(
      /posthog|trackEvent|captureException|Sentry|@mobile\/analytics/i,
    );
  });

  it("the page adds no member-facing words of its own: every string it shows is translated", () => {
    const shown = new Set<string>([
      "Confirm it's you",
      "Start again",
      "Back to profile",
      STEP_UP_ERROR_COPY.FRESH_SIGN_IN_REQUIRED,
      STEP_UP_ERROR_COPY.AUTH_SERVICE_UNAVAILABLE,
      STEP_UP_ERROR_COPY.SESSION_REAUTH_REQUIRED,
      STEP_UP_ERROR_COPY.SIGN_IN_MISMATCH,
      STEP_UP_ERROR_COPY.TERMS_REACCEPTANCE_REQUIRED,
      // The generic words for a trip with no known purpose.
      STEP_UP_BODY_COPY.social_link,
      STEP_UP_SUPPORT_COPY.social_link,
      ...LINE_WEB_PROOF_PURPOSES.flatMap((purpose) => [
        STEP_UP_BODY_COPY[purpose],
        STEP_UP_SUPPORT_COPY[purpose],
      ]),
    ]);

    for (const english of shown) {
      expect(translateCopy(english, "th"), `th: ${english}`).not.toBe(english);
      expect(translateCopy(english, "vi"), `vi: ${english}`).not.toBe(english);
    }
  });

  it.each([
    "auth/lineProofFlow.ts",
    "screens/CustomerLineProofCallbackScreen.tsx",
  ])("%s > never reads LINE's access token or profile", (file) => {
    const source = read(file);

    expect(source).not.toMatch(/getAccessToken|getProfile/);
  });

  it.each(["auth/lineWebProof.ts", "auth/lineProofFlow.ts"])(
    "%s > arms no timer, so nothing in it can clear state on one",
    (file) => {
      expect(read(file)).not.toMatch(
        /setTimeout|setInterval|requestAnimationFrame/,
      );
    },
  );

  it("the page's only timer reveals the Start again button and clears nothing", () => {
    const source = read("screens/CustomerLineProofCallbackScreen.tsx");

    expect(source.match(/setTimeout\(/g) ?? []).toHaveLength(1);
    expect(source).toMatch(/setTimeout\(\s*\(\) => setShowStartAgain\(true\)/);
  });

  it("the route reads the arrival fact once, at module evaluation, from what the capture returns", () => {
    const route = readFileSync(
      join(sourceRoot, "../app/auth/line-callback.tsx"),
      "utf8",
    );

    expect(route).toMatch(
      /^const ARRIVED_WITH_RETURN_PARAMS = captureLineAuthReturnHref\(\) !== null;$/m,
    );
  });

  it("the flow never recomputes the arrival fact from the address bar or from storage", () => {
    const source = read("auth/lineProofFlow.ts");

    expect(source).not.toMatch(
      /hasLineAuthReturnParams|window\.location\.(?:href|search)|sessionStorage|localStorage/,
    );
  });

  it("lineWebProof.ts > its only storage write is the marker record", () => {
    const source = read("auth/lineWebProof.ts");
    const writes = source.match(/\.setItem\(/g) ?? [];

    expect(writes).toHaveLength(1);
    expect(source).toMatch(/setItem\(LINE_PROOF_MARKER_KEY,/);
    expect(source).not.toMatch(/localStorage/);
  });

  it("lineWebProof.ts > the held proof is a module variable, not an exported value or a storage record", () => {
    const source = read("auth/lineWebProof.ts");

    expect(source).toMatch(/^let held[A-Za-z]*\b/m);
    expect(source).not.toMatch(/export (?:let|var)\b/);
  });

  it("lineProofFlow.ts > the ID token is read from init in two places only, the null check and the one prove argument, and no secret-named key reaches a URL, the address bar or storage", () => {
    const source = read("auth/lineProofFlow.ts");

    expect(source.match(/init\.idToken/g) ?? []).toHaveLength(2);
    expect(source).toMatch(/if \(init\.idToken === null\) \{/);
    expect(source).toMatch(/lineIdToken: init\.idToken,/);
    // A key that names a secret; the one literal key it sets is "intent".
    expect(source).not.toMatch(
      /searchParams\.set\(\s*["'][^"']*(?:token|proof|code|phone)/i,
    );
    expect(source).not.toMatch(/(?:location\.(?:href|assign)|\.hash)\s*=/);
    expect(source).not.toMatch(/\.setItem\(/);
  });

  it.each([
    "buildLineProofCallbackUrl",
    "startLineProofLogin",
    "prepareLineProofReturn",
    "runLineProofInit",
  ])(
    "lineLogin.ts %s > no log, no token read except runLineProofInit's one ID token, no storage write",
    (name) => {
      const body = functionBody(read("auth/lineLogin.ts"), name);

      expect(body).not.toMatch(/\bconsole\./);
      expect(body).not.toMatch(/getAccessToken|getProfile/);
      expect(body).not.toMatch(/\.setItem\(/);
      if (name !== "runLineProofInit") {
        expect(body).not.toMatch(/getIDToken/);
      }
    },
  );
});
