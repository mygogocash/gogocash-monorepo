import { describe, expect, it, vi } from "vitest";
import type { MobileSessionIdentity } from "@mobile/auth/session";

import {
  acceptCurrentTerms,
  canAcceptTermsRevision,
  fetchTermsAcceptanceStatus,
  isLegalReacceptanceAllowedPath,
  parseTermsAcceptanceStatus,
  recordCurrentTermsDecline,
  TermsAcceptanceParseError,
  termsAcceptanceParseContext,
} from "./legalAcceptance";

const requiredStatus = {
  required: true,
  grandfathered: false,
  current: {
    version: "2.3",
    contentSha256: "a".repeat(64),
    effectiveAt: "2026-09-01T00:00:00.000Z",
  },
  accepted: {
    version: "2.2",
    contentSha256: "b".repeat(64),
    acceptedAt: "2026-08-02T00:00:00.000Z",
  },
};

describe("terms reacceptance contract", () => {
  it("validates a required response", () => {
    expect(parseTermsAcceptanceStatus(requiredStatus)).toEqual(requiredStatus);
  });

  it("enables acceptance only for the validated document matching the required version, hash, and effective date", () => {
    const status = parseTermsAcceptanceStatus(requiredStatus);
    const matching = {
      slug: "terms-of-service",
      type: "terms_of_service" as const,
      title: "Terms of Service",
      version: "2.3",
      contentSha256: "a".repeat(64),
      effectiveAt: "2026-09-01T00:00:00.000Z",
      publishedAt: "2026-08-20T00:00:00.000Z",
      markdown: "validated",
    };
    expect(canAcceptTermsRevision(status, matching)).toBe(true);
    expect(
      canAcceptTermsRevision(status, {
        ...matching,
        contentSha256: "c".repeat(64),
      }),
    ).toBe(false);
  });

  it("rejects required status without a current document", () => {
    expect(() =>
      parseTermsAcceptanceStatus({ ...requiredStatus, current: null }),
    ).toThrow();
  });

  // #1373 — this case used to assert that null legacy evidence parsed ONLY
  // when the live verdict was `grandfathered: true, required: false`. That
  // expectation encoded the defect: `accepted` is a historical record frozen at
  // the user's last acceptance, while `grandfathered` is a live verdict about
  // today's revision, so coupling them made a legacy account unparseable the
  // moment a new Terms revision shipped. The `grandfathered: false` half of the
  // old assertion is now the regression case immediately below.
  it("accepts null legacy evidence regardless of the live grandfathering verdict", () => {
    const grandfathered = {
      required: false,
      grandfathered: true,
      current: requiredStatus.current,
      accepted: {
        version: "2.2",
        contentSha256: null,
        acceptedAt: null,
      },
    };
    expect(parseTermsAcceptanceStatus(grandfathered)).toEqual(grandfathered);
  });

  // #1373 / #1390 — a user who accepted Terms 2.1 before hash capture and never
  // re-accepted gets `{version:'2.1', contentSha256:null, acceptedAt:null}` with
  // `grandfathered:false, required:true`. This threw on every app boot, which
  // crashed the very screen that offers acceptance, so `required` never cleared
  // and the API kept refusing mints with a 428 (#1390).
  it("parses a legacy hashless acceptance that a newer revision has superseded", () => {
    const legacy = {
      required: true,
      grandfathered: false,
      current: requiredStatus.current,
      accepted: {
        version: "2.1",
        contentSha256: null,
        acceptedAt: null,
      },
    };
    expect(parseTermsAcceptanceStatus(legacy)).toEqual(legacy);
    // The gate keys off `required` alone, so the notice still engages.
    expect(parseTermsAcceptanceStatus(legacy).required).toBe(true);
  });

  it("parses a legacy acceptance that stored a timestamp but no hash", () => {
    const partial = {
      required: true,
      grandfathered: false,
      current: requiredStatus.current,
      accepted: {
        version: "2.1",
        contentSha256: null,
        acceptedAt: "2026-07-01T00:00:00.000Z",
      },
    };
    expect(parseTermsAcceptanceStatus(partial)).toEqual(partial);
  });

  it.each([
    ["a non-numeric version", { version: "two-point-one" }],
    ["a non-hex hash", { contentSha256: "z".repeat(64) }],
    ["a truncated hash", { contentSha256: "a".repeat(63) }],
    ["an unparseable timestamp", { acceptedAt: "not-a-date" }],
    ["a missing hash key", { contentSha256: undefined }],
    ["a missing timestamp key", { acceptedAt: undefined }],
  ])("still rejects %s", (_label, override) => {
    expect(() =>
      parseTermsAcceptanceStatus({
        ...requiredStatus,
        accepted: { ...requiredStatus.accepted, ...override },
      }),
    ).toThrow("Accepted terms revision is invalid.");
  });

  it("attaches non-PII shape diagnostics to a parse failure", () => {
    let thrown: unknown;
    try {
      parseTermsAcceptanceStatus({
        ...requiredStatus,
        accepted: { ...requiredStatus.accepted, contentSha256: "z".repeat(64) },
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(TermsAcceptanceParseError);
    expect(termsAcceptanceParseContext(thrown)).toEqual({
      accepted_present: true,
      accepted_version_valid: true,
      accepted_sha_present: true,
      accepted_sha_valid: false,
      accepted_at_present: true,
      accepted_at_valid: true,
      current_present: true,
      current_version_valid: true,
      grandfathered: false,
      required: true,
    });
    // No acceptance value may ride along with the diagnostics.
    const serialized = JSON.stringify(termsAcceptanceParseContext(thrown));
    expect(serialized).not.toContain("z".repeat(64));
    expect(serialized).not.toContain("2.2");
    expect(termsAcceptanceParseContext(new Error("unrelated"))).toEqual({});
  });

  it("uses the authenticated canonical endpoints and exact acceptance body", async () => {
    const expectedSessionIdentity: MobileSessionIdentity = {
      accessToken: "token-1",
      accountId: "user-1",
    };
    const get = vi.fn().mockResolvedValue(requiredStatus);
    const post = vi
      .fn()
      .mockResolvedValue({ ...requiredStatus, required: false });
    await expect(
      fetchTermsAcceptanceStatus({ get, post }, expectedSessionIdentity),
    ).resolves.toMatchObject({ required: true });
    await expect(
      acceptCurrentTerms(
        { get, post },
        { version: "2.3", contentSha256: "a".repeat(64) },
        expectedSessionIdentity,
      ),
    ).resolves.toMatchObject({ required: false });
    expect(get).toHaveBeenCalledWith("/legal-documents/terms/acceptance-status", {
      expectedSessionIdentity,
    });
    expect(post).toHaveBeenCalledWith(
      "/legal-documents/terms/acceptances",
      {
        version: "2.3",
        contentSha256: "a".repeat(64),
      },
      undefined,
      { expectedSessionIdentity },
    );
    post.mockResolvedValueOnce({ recorded: true });
    await expect(
      recordCurrentTermsDecline(
        { get, post },
        { version: "2.3", contentSha256: "a".repeat(64) },
        expectedSessionIdentity,
      ),
    ).resolves.toEqual({ recorded: true });
    expect(post).toHaveBeenCalledWith(
      "/legal-documents/terms/declines",
      {
        version: "2.3",
        contentSha256: "a".repeat(64),
      },
      undefined,
      { expectedSessionIdentity },
    );
  });
});

describe("reacceptance route preservation", () => {
  it.each([
    "/terms-of-service",
    "/term-of-use",
    "/privacy-notice",
    "/privacy-center",
    "/account-deletion",
    "/missing-orders",
    "/profile",
    "/profile/info",
    "/wallet",
    "/withdraw",
    "/withdraw/my-cashback",
    "/legal",
    "/legal/cashback-program-rules",
  ])("allows %s", (path) =>
    expect(isLegalReacceptanceAllowedPath(path)).toBe(true),
  );

  it.each(["/", "/discover", "/golink", "/quest", "/shop/example"])(
    "blocks %s",
    (path) => expect(isLegalReacceptanceAllowedPath(path)).toBe(false),
  );
});
