import { describe, expect, it, vi } from "vitest";

import { ApiError, createMobileApiClient } from "@mobile/api/client";
import type { MobileSessionStore } from "@mobile/auth/session";

/*
 * #3094 — a repeat missing-order claim is refused with 409
 * MISSING_ORDER_ALREADY_TRACKED plus a closed-set `tracked_status`. The claim
 * goes over multipart (fetch, or XHR when evidence uploads are on), so both
 * transports must carry that one status into ApiError.details, validate it
 * against the closed set, and copy nothing else.
 */

function createSessionStore(): MobileSessionStore {
  return {
    clearSession: vi.fn(async () => undefined),
    clearSessionIfAccessTokenMatches: vi.fn(async () => false),
    getSession: vi.fn(async () => ({
      _id: "user-a",
      access_token: "claim-token-a",
    })),
    setSession: vi.fn(),
    updateSessionIfAccessTokenMatches: vi.fn(async () => false),
  };
}

function refuseOverFetch(status: number, body: Record<string, unknown>) {
  return createMobileApiClient({
    baseUrl: "https://api-staging.gogocash.co",
    fetchImpl: vi.fn(async () => Response.json(body, { status })),
    sessionStore: createSessionStore(),
  })
    .postFormData("/offer/saveMissingOrder", new FormData())
    .catch((caught: unknown) => caught);
}

class RespondingXhr {
  static body: unknown = null;
  static status = 0;

  status = 0;
  responseText = "";
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  upload = { onprogress: null };

  open(): void {}
  setRequestHeader(): void {}
  abort(): void {}
  send(): void {
    this.status = RespondingXhr.status;
    this.responseText = JSON.stringify(RespondingXhr.body);
    queueMicrotask(() => this.onload?.());
  }
}

function refuseOverXhr(status: number, body: Record<string, unknown>) {
  RespondingXhr.status = status;
  RespondingXhr.body = body;
  return createMobileApiClient({
    baseUrl: "https://api-staging.gogocash.co",
    fetchImpl: vi.fn() as unknown as typeof fetch,
    sessionStore: createSessionStore(),
    xhrImpl: RespondingXhr as never,
  })
    .postFormDataWithProgress("/offer/saveMissingOrder", new FormData())
    .catch((caught: unknown) => caught);
}

describe.each([
  ["fetch multipart", refuseOverFetch],
  ["XHR multipart", refuseOverXhr],
])(
  "ApiError details for repeat missing-order claims (%s)",
  (_label, refuse) => {
    it.each(["approved", "pending", "rejected"])(
      "copies tracked_status %s from MISSING_ORDER_ALREADY_TRACKED",
      async (trackedStatus) => {
        const error = await refuse(409, {
          statusCode: 409,
          code: "MISSING_ORDER_ALREADY_TRACKED",
          tracked_status: trackedStatus,
          message: "We already tracked this order.",
        });

        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).code).toBe("MISSING_ORDER_ALREADY_TRACKED");
        expect((error as ApiError).details).toEqual({
          tracked_status: trackedStatus,
        });
      },
    );

    it("drops a tracked_status outside the closed set", async () => {
      const error = (await refuse(409, {
        code: "MISSING_ORDER_ALREADY_TRACKED",
        tracked_status: "paid",
        message: "We already tracked this order.",
      })) as ApiError;

      expect(error.code).toBe("MISSING_ORDER_ALREADY_TRACKED");
      expect(error.details).toBeUndefined();
    });

    it("never copies tracked_status for another code", async () => {
      const error = (await refuse(409, {
        code: "MISSING_ORDER_ALREADY_CLAIMED",
        tracked_status: "approved",
        message: "You already filed a claim for this order.",
      })) as ApiError;

      expect(error.code).toBe("MISSING_ORDER_ALREADY_CLAIMED");
      expect(error.details).toBeUndefined();
    });
  },
);
