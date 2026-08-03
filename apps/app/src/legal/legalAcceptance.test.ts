import { describe, expect, it, vi } from "vitest";
import type { MobileSessionIdentity } from "@mobile/auth/session";

import {
  acceptCurrentTerms,
  canAcceptTermsRevision,
  fetchTermsAcceptanceStatus,
  isLegalReacceptanceAllowedPath,
  parseTermsAcceptanceStatus,
  recordCurrentTermsDecline,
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

  it("accepts null legacy evidence only for a grandfathered 2.2 account", () => {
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
    expect(() =>
      parseTermsAcceptanceStatus({ ...grandfathered, grandfathered: false }),
    ).toThrow("Accepted terms revision is invalid.");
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
