import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MISSING_ORDER_EVIDENCE_REJECTED_CODE,
  MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE,
  formatMissingOrderEvidenceRejectionReason,
  readMissingOrderEvidenceRejection,
  submitMissingOrder,
  submitMissingOrderWithEvidence,
} from "../account/missingOrderResource";
import { ApiError } from "../api/client";

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: vi.fn(),
}));

const { getSharedMobileApiClient } = await import("@mobile/api/sharedClient");

// #1861 slice 2 — the resource half of evidence upload. The server (slice 1)
// accepts multipart 'documents' on POST /offer/saveMissingOrder when ITS flag
// is on, re-encodes every image, and 400s the WHOLE claim if any file fails —
// one atomic request, one result. The client flag decides whether files pass
// through at all; OFF keeps the existing 503 fence byte-identical.

const requestIdentity = {
  accessToken: "backend-user-a",
  accountId: "user-a",
};

function evidencePayload(
  files: readonly { name: string; uri: string; file?: Blob }[],
) {
  return {
    amount: "100",
    apiUrl: "https://api.example.com",
    files,
    note: "missing cashback",
    offerId: "offer-1",
    orderId: "ORD-9",
    purchaseDate: "2026-01-15",
    requestIdentity,
  };
}

function pngBlob(): Blob {
  return new Blob(["fake-png-bytes"], { type: "image/png" });
}

beforeEach(() => {
  vi.mocked(getSharedMobileApiClient).mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("submitMissingOrderWithEvidence — flag OFF (default)", () => {
  it("rejects 503 with the exact fence copy before any network work", async () => {
    delete process.env.EXPO_PUBLIC_MISSING_ORDER_EVIDENCE;

    const handle = submitMissingOrderWithEvidence(
      evidencePayload([
        { file: pngBlob(), name: "receipt-1.png", uri: "blob:1" },
      ]),
    );

    const caught = await handle.promise.catch((error) => error);
    expect(caught).toBeInstanceOf(ApiError);
    expect(caught).toMatchObject({
      message: MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE,
      status: 503,
    });
    expect(getSharedMobileApiClient).not.toHaveBeenCalled();
  });
});

describe("submitMissingOrderWithEvidence — flag ON", () => {
  beforeEach(() => {
    vi.stubEnv("EXPO_PUBLIC_MISSING_ORDER_EVIDENCE", "1");
  });

  it("appends every file under 'documents' (the server FilesInterceptor field) beside the exact metadata fields", async () => {
    const postFormDataWithProgress = vi.fn().mockResolvedValue({ ok: true });
    vi.mocked(getSharedMobileApiClient).mockResolvedValue({
      postFormDataWithProgress,
    } as never);
    const onUploadProgress = vi.fn();

    const handle = submitMissingOrderWithEvidence(
      evidencePayload([
        { file: pngBlob(), name: "receipt-1.png", uri: "blob:1" },
        { file: pngBlob(), name: "receipt-2.png", uri: "blob:2" },
      ]),
      { onUploadProgress },
    );
    await expect(handle.promise).resolves.toEqual({ ok: true });

    expect(postFormDataWithProgress).toHaveBeenCalledTimes(1);
    const [path, formData, options] = postFormDataWithProgress.mock.calls[0];
    expect(path).toBe("/offer/saveMissingOrder");

    const sent = formData as FormData;
    // Metadata fields exactly as today — the atomic claim is unchanged.
    expect(sent.get("offer_id")).toBe("offer-1");
    expect(sent.get("orderId")).toBe("ORD-9");
    expect(sent.get("purchaseDate")).toBe("2026-01-15");
    expect(sent.get("note")).toBe("missing cashback");
    expect(sent.get("amount")).toBe("100");
    // Every file rides under 'documents' — the exact field name the server reads.
    const documents = sent.getAll("documents");
    expect(documents).toHaveLength(2);
    expect((documents[0] as File).name).toBe("receipt-1.png");
    expect((documents[1] as File).name).toBe("receipt-2.png");

    // The session fence + progress + abort all travel with the request.
    expect(options.expectedSessionIdentity).toBe(requestIdentity);
    expect(options.signal).toBeInstanceOf(AbortSignal);
    options.onUploadProgress(5, 10);
    expect(onUploadProgress).toHaveBeenCalledWith(5, 10);
  });

  it("abort() aborts the request's signal and the distinct AbortError outcome passes through unwrapped", async () => {
    let capturedSignal: AbortSignal | undefined;
    const postFormDataWithProgress = vi.fn(
      (_path: string, _formData: FormData, options: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          capturedSignal = options.signal;
          options.signal?.addEventListener("abort", () => {
            const abortError = new Error("Upload aborted.");
            abortError.name = "AbortError";
            reject(abortError);
          });
        }),
    );
    vi.mocked(getSharedMobileApiClient).mockResolvedValue({
      postFormDataWithProgress,
    } as never);

    const handle = submitMissingOrderWithEvidence(
      evidencePayload([
        { file: pngBlob(), name: "receipt-1.png", uri: "blob:1" },
      ]),
    );
    await vi.waitFor(() =>
      expect(postFormDataWithProgress).toHaveBeenCalledTimes(1),
    );

    handle.abort();
    expect(capturedSignal?.aborted).toBe(true);

    const caught = await handle.promise.catch((error) => error);
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).name).toBe("AbortError");
    expect(caught).not.toBeInstanceOf(ApiError);
  });

  it("refuses a file without real bytes (native descriptor path is slice 3) with the same 503 fence", async () => {
    const postFormDataWithProgress = vi.fn();
    vi.mocked(getSharedMobileApiClient).mockResolvedValue({
      postFormDataWithProgress,
    } as never);

    const handle = submitMissingOrderWithEvidence(
      evidencePayload([{ name: "receipt-1.png", uri: "file:///receipt-1" }]),
    );

    await expect(handle.promise).rejects.toMatchObject({
      message: MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE,
      status: 503,
    });
    expect(postFormDataWithProgress).not.toHaveBeenCalled();
  });

  it("submitMissingOrder lets files pass through to the same atomic upload when the flag is on", async () => {
    const postFormDataWithProgress = vi.fn().mockResolvedValue({ ok: true });
    vi.mocked(getSharedMobileApiClient).mockResolvedValue({
      postFormDataWithProgress,
    } as never);

    await expect(
      submitMissingOrder(
        evidencePayload([
          { file: pngBlob(), name: "receipt-1.png", uri: "blob:1" },
        ]),
      ),
    ).resolves.toEqual({ ok: true });
    expect(postFormDataWithProgress).toHaveBeenCalledTimes(1);
  });
});

// #1861 slice 3 — the per-file rejection reader. The server refuses the WHOLE
// claim with 400 { message, code: 'EVIDENCE_FILE_REJECTED', file, reason }
// (packages/contracts/src/missing-order-evidence.ts). The transport keeps only
// the validated `code` on ApiError, so `file` + `reason` must ride as the
// payload's own fields on the error (or its `cause`) — this reader is the ONE
// integration seam, and anything it cannot parse falls back to the aggregate
// error path the screen has always had.
describe("readMissingOrderEvidenceRejection", () => {
  function rejectedError(extra: Record<string, unknown>): ApiError {
    return Object.assign(
      new ApiError(
        "receipt-2.png is not an accepted image.",
        400,
        MISSING_ORDER_EVIDENCE_REJECTED_CODE,
      ),
      extra,
    );
  }

  it("parses file + reason carried on the ApiError itself", () => {
    const rejection = readMissingOrderEvidenceRejection(
      rejectedError({ file: "receipt-2.png", reason: "mime_mismatch" }),
    );
    expect(rejection).toEqual({
      file: "receipt-2.png",
      message: "receipt-2.png is not an accepted image.",
      reason: "mime_mismatch",
    });
  });

  it("parses file + reason carried on the error's cause (payload passthrough)", () => {
    const error = new ApiError(
      "receipt-1.png is larger than 5 MB.",
      400,
      MISSING_ORDER_EVIDENCE_REJECTED_CODE,
      undefined,
      undefined,
      { cause: { file: "receipt-1.png", reason: "too_large" } },
    );
    expect(readMissingOrderEvidenceRejection(error)).toEqual({
      file: "receipt-1.png",
      message: "receipt-1.png is larger than 5 MB.",
      reason: "too_large",
    });
  });

  it("returns null for errors without the code — network, 500s, legacy strings", () => {
    expect(
      readMissingOrderEvidenceRejection(
        new ApiError("receipt-1.png could not be re-encoded", 400),
      ),
    ).toBeNull();
    expect(
      readMissingOrderEvidenceRejection(
        new ApiError("Network request failed", 0, "NETWORK_ERROR"),
      ),
    ).toBeNull();
    expect(readMissingOrderEvidenceRejection(new Error("boom"))).toBeNull();
    expect(readMissingOrderEvidenceRejection(undefined)).toBeNull();
  });

  it("returns null when the code is right but the payload fields are unusable", () => {
    // The real transport today drops file/reason — this is the degraded mode
    // the screen must survive: aggregate error, no chip marking.
    expect(readMissingOrderEvidenceRejection(rejectedError({}))).toBeNull();
    expect(
      readMissingOrderEvidenceRejection(
        rejectedError({ file: "  ", reason: "mime_mismatch" }),
      ),
    ).toBeNull();
    expect(
      readMissingOrderEvidenceRejection(
        rejectedError({ file: "receipt-2.png", reason: "not_a_reason" }),
      ),
    ).toBeNull();
  });

  it("is bound to ApiError — a bare object with the same shape is not trusted", () => {
    expect(
      readMissingOrderEvidenceRejection({
        code: MISSING_ORDER_EVIDENCE_REJECTED_CODE,
        file: "receipt-2.png",
        message: "receipt-2.png is not an accepted image.",
        reason: "mime_mismatch",
      }),
    ).toBeNull();
  });
});

describe("formatMissingOrderEvidenceRejectionReason", () => {
  it("maps each stable reason kind to its member-facing copy", () => {
    expect(formatMissingOrderEvidenceRejectionReason("mime_mismatch")).toBe(
      "This file's contents don't match its image type.",
    );
    expect(formatMissingOrderEvidenceRejectionReason("unreadable")).toBe(
      "This image could not be opened as a picture.",
    );
    expect(formatMissingOrderEvidenceRejectionReason("too_large")).toBe(
      "This image is larger than 5 MB.",
    );
    expect(formatMissingOrderEvidenceRejectionReason("too_many")).toBe(
      "This claim can include at most 5 images.",
    );
  });
});
