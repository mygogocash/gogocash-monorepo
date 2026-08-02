import { describe, expect, it } from "vitest";

import { resolveFirebaseAuthDomain } from "@mobile/auth/firebaseClient";

describe("firebase client auth domain", () => {
  it.each([
    "app.gogocash.co",
    "preview.gogocash.co",
    "app-staging.gogocash.co",
  ])(
    "uses the hosted app origin for %s so Safari redirect state stays first-party",
    (hostname) => {
      expect(
        resolveFirebaseAuthDomain(
          "gogocash-7518f.firebaseapp.com",
          hostname,
        ),
      ).toBe(hostname);
    },
  );

  it.each([
    "localhost",
    "customer.example",
    "service.up.railway.app",
    "beta.gogocash.co",
    "gogocash.co",
    "staging.gogocash.co",
    "www.gogocash.co",
    "",
  ])(
    "keeps the configured Firebase helper for non-hosted origin %s",
    (hostname) => {
      expect(
        resolveFirebaseAuthDomain(
          "gogocash-7518f.firebaseapp.com",
          hostname,
        ),
      ).toBe("gogocash-7518f.firebaseapp.com");
    },
  );
});
