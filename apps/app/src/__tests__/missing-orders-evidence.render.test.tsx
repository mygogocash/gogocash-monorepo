import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

// #1861 slice 2 — evidence upload, web-first, dark by default. This suite runs
// with the REAL flag resolution: the render harness is react-native-web, so
// Platform.OS === "web" and stubbing EXPO_PUBLIC_MISSING_ORDER_EVIDENCE="1"
// exercises exactly the shipped web path. The native answer (same env, picker
// stays dark) is pinned by the resolver matrix in
// missing-order-evidence-flag.test.ts plus the seam-forced render suite in
// missing-orders-evidence-native.render.test.tsx.

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: vi.fn(),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    _id: "missing-orders-user",
    access_token: "missing-orders-user-token",
  }),
}));

// handleSubmit re-verifies the shared session store immediately before and
// after the claim leaves the device; hand it the same account the snapshot
// mock reports so a real submit can complete.
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: vi.fn(async () => ({
    getSession: async () => ({
      _id: "missing-orders-user",
      access_token: "missing-orders-user-token",
    }),
  })),
}));

import { CustomerMissingOrdersScreen } from "@mobile/screens/CustomerMissingOrdersScreen";
import { ToastProvider } from "@mobile/components/Toast";
import { ApiError } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE } from "@mobile/account/missingOrderResource";

const CLAIM_BRANDS_PATH = "/offer/claim-brands";

type CapturedUpload = {
  formData: FormData;
  options: {
    expectedSessionIdentity?: unknown;
    onUploadProgress?: (loaded: number, total: number) => void;
    signal?: AbortSignal;
  };
  path: string;
  reject: (error: unknown) => void;
  resolve: (value: unknown) => void;
};

let uploads: CapturedUpload[] = [];

function backendClient() {
  const get = vi.fn((path: string) => {
    if (path.startsWith(CLAIM_BRANDS_PATH)) {
      return Promise.resolve({
        data: [{ id: "live-offer-1", brand: "Live Merchant", live: true }],
      });
    }
    // The profile _id MUST match the mocked session account:
    // useCustomerAccountResource rejects a profile owned by anyone else, and a
    // rejected profile leaves profileUserId empty — which refuses the submit.
    return Promise.resolve({ _id: "missing-orders-user", provider: "phone" });
  });
  const post = vi.fn(() =>
    Promise.resolve({ data: [], limit: 10, page: 1, total: 0, totalPages: 0 }),
  );
  const postFormDataWithProgress = vi.fn(
    (path: string, formData: FormData, options: CapturedUpload["options"]) =>
      new Promise((resolve, reject) => {
        options.signal?.addEventListener("abort", () => {
          const abortError = new Error("Upload aborted.");
          abortError.name = "AbortError";
          reject(abortError);
        });
        uploads.push({ formData, options, path, reject, resolve });
      }),
  );
  const client = { get, post, postFormData: vi.fn(), postFormDataWithProgress };
  vi.mocked(getSharedMobileApiClient).mockResolvedValue(client as never);
  return client;
}

function renderMissingOrders() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        ToastProvider,
        null,
        createElement(CustomerMissingOrdersScreen),
      ),
    ),
  );
}

function pngFile(name: string): File {
  return new File(["fake-png-bytes"], name, { type: "image/png" });
}

// The picker parks its hidden <input type="file"> in the DOM (some browsers
// ignore .click() on a detached input), which is also what lets this suite
// drive a real change event through the real onchange handler.
function pickImages(files: File[]) {
  fireEvent.click(screen.getByRole("button", { name: "Add images" }));
  const input = document.querySelector(
    '[data-testid="missing-order-evidence-input"]',
  ) as HTMLInputElement;
  expect(input).toBeTruthy();
  Object.defineProperty(input, "files", { configurable: true, value: files });
  fireEvent.change(input);
}

async function fillClaimForm() {
  await waitFor(() => {
    expect(
      screen.queryByRole("progressbar", { name: /Loading merchant catalog/ }),
    ).toBeNull();
  });
  fireEvent.click(screen.getByText(/^Store or marketplace/));
  fireEvent.click(await screen.findByRole("button", { name: "Live Merchant" }));
  fireEvent.change(screen.getByPlaceholderText("Order ID *"), {
    target: { value: "GC-2026-0001" },
  });
  fireEvent.change(screen.getByPlaceholderText("Purchase Amount in THB *"), {
    target: { value: "100" },
  });
  fireEvent.change(screen.getByLabelText("Purchase Date"), {
    target: { value: "2026-08-01" },
  });
  // Every field must actually hold its value before submit — assert the
  // rendered state so a refusal names the field that stayed empty.
  expect(screen.getByText("Live Merchant")).toBeTruthy();
  expect(screen.getByDisplayValue("GC-2026-0001")).toBeTruthy();
  expect(screen.getByDisplayValue("100")).toBeTruthy();
  expect(screen.getByDisplayValue("2026-08-01")).toBeTruthy();
}

async function submitClaim() {
  // The profile fetch (whose _id the validation requires) races the first tap;
  // a member would simply tap again, so the helper does too until the claim
  // actually leaves the form.
  await waitFor(() => {
    if (uploads.length === 0) {
      fireEvent.click(screen.getAllByText("Submit claim")[0]);
      expect(uploads.length).toBeGreaterThan(0);
    }
  });
}

beforeEach(() => {
  uploads = [];
  vi.mocked(getSharedMobileApiClient).mockReset();
  backendClient();
  vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
  vi.stubEnv("EXPO_PUBLIC_MISSING_ORDER_EVIDENCE", "1");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("CustomerMissingOrdersScreen — evidence upload (flag ON, web, backend)", () => {
  it("renders the existing picker in backend mode instead of the unavailable notice", async () => {
    renderMissingOrders();

    expect(
      screen.queryByText(MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE),
    ).toBeNull();
    expect(screen.queryByText("Receipt upload unavailable")).toBeNull();
    expect(await screen.findByLabelText("Add images")).toBeTruthy();
  });

  it("submits ONE atomic multipart claim with every file under 'documents' and drives the aggregate bar from real progress events", async () => {
    renderMissingOrders();
    await fillClaimForm();
    pickImages([pngFile("receipt-1.png"), pngFile("receipt-2.png")]);
    await submitClaim();

    const upload = uploads[0];
    expect(upload.path).toBe("/offer/saveMissingOrder");
    const documents = upload.formData.getAll("documents");
    expect(documents).toHaveLength(2);
    expect((documents[0] as File).name).toBe("receipt-1.png");
    expect((documents[1] as File).name).toBe("receipt-2.png");

    // One aggregate progressbar for the claim — the server contract is one
    // atomic request, so per-file progress would be fiction (slice 3 owns
    // per-file status).
    const bar = await screen.findByRole("progressbar", {
      name: /Uploading your claim/,
    });
    expect(bar.getAttribute("aria-valuenow")).toBe("0");
    await act(async () => {
      upload.options.onUploadProgress?.(50, 100);
    });
    expect(bar.getAttribute("aria-valuenow")).toBe("50");

    await act(async () => {
      upload.resolve({ ok: true });
    });
    // Success routes the member to the claim list — "the new row IS the
    // confirmation" (the page-split design): the form panel unmounts, so the
    // review sub-section becoming visible is the success signal.
    expect(await screen.findByText("Your missing conversions")).toBeTruthy();
  });

  it("cancel aborts the upload and returns the form to editable with the picked files intact", async () => {
    renderMissingOrders();
    await fillClaimForm();
    pickImages([pngFile("receipt-1.png")]);
    await submitClaim();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(screen.queryByRole("progressbar", { name: /Uploading your claim/ })).toBeNull();
    });
    // Editable again (the CTA is no longer in its Loading… state), no error
    // alert, and the picked file is still attached.
    expect(screen.getAllByText("Submit claim").length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("receipt-1.png")).toBeTruthy();
    expect(uploads[0].options.signal?.aborted).toBe(true);
  });

  // #3094 — a repeat claim for an order we already tracked. Filing it again
  // cannot succeed, so the member reads the tracked status and gets no retry.
  it("a 409 ALREADY_TRACKED shows the tracked status in words and offers no Try again", async () => {
    renderMissingOrders();
    await fillClaimForm();
    pickImages([pngFile("receipt-1.png")]);
    await submitClaim();

    await act(async () => {
      uploads[0].reject(
        new ApiError(
          "We already tracked this order and its cashback is approved.",
          409,
          "MISSING_ORDER_ALREADY_TRACKED",
          undefined,
          undefined,
          { trackedStatus: "approved" },
        ),
      );
    });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "We already tracked this order. Its cashback is in your Wallet.",
    );
    expect(screen.queryByText(/HTTP 409/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("a 409 ALREADY_CLAIMED says the claim was already filed and offers no Try again", async () => {
    renderMissingOrders();
    await fillClaimForm();
    pickImages([pngFile("receipt-1.png")]);
    await submitClaim();

    await act(async () => {
      uploads[0].reject(
        new ApiError(
          "You already filed a claim for this order.",
          409,
          "MISSING_ORDER_ALREADY_CLAIMED",
        ),
      );
    });

    expect(
      await screen.findByText("You already filed a claim for this order."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("a server 400 shows the owner's try-again line and Try again re-submits the same claim once more", async () => {
    renderMissingOrders();
    await fillClaimForm();
    pickImages([pngFile("receipt-1.png")]);
    await submitClaim();

    await act(async () => {
      uploads[0].reject(
        new ApiError("receipt-1.png could not be re-encoded", 400),
      );
    });

    // Owner decision, 13 Nov 2026: one line, never "HTTP 400: …".
    expect(
      await screen.findByText(
        "Try sending again, or chat with our team on LINE.",
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(uploads.length).toBe(2));
    // The SAME claim: the retry carries the same evidence set.
    expect(uploads[1].formData.getAll("documents")).toHaveLength(1);
  });

  // #1861 slice 3 — per-file status chips + retry UX. The server refuses the
  // WHOLE claim (all-or-nothing: nothing was stored), so exactly ONE chip may
  // carry a failed mark — the file the 400 names — and no chip may claim
  // success. The rejection contract is
  // packages/contracts/src/missing-order-evidence.ts:
  // { message, code: 'EVIDENCE_FILE_REJECTED', file, reason }.
  it("marks the named file's chip on EVIDENCE_FILE_REJECTED, remove + Try again re-submits exactly the remaining files", async () => {
    renderMissingOrders();
    await fillClaimForm();
    pickImages([
      pngFile("receipt-1.png"),
      pngFile("receipt-2.png"),
      pngFile("receipt-3.png"),
    ]);
    await submitClaim();

    await act(async () => {
      uploads[0].reject(
        Object.assign(
          new ApiError(
            "receipt-2.png is not an accepted image.",
            400,
            "EVIDENCE_FILE_REJECTED",
          ),
          { file: "receipt-2.png", reason: "mime_mismatch" },
        ),
      );
    });

    // THAT file's chip carries the mapped reason, named for assistive tech.
    const reasonCopy = "This file's contents don't match its image type.";
    expect(await screen.findByText(reasonCopy)).toBeTruthy();
    expect(
      screen.getByLabelText(`receipt-2.png: ${reasonCopy}`),
    ).toBeTruthy();
    // Other chips stay neutral: one failed mark, no invented per-file success.
    expect(screen.getAllByText(reasonCopy)).toHaveLength(1);
    expect(screen.queryByLabelText(/^receipt-1\.png:/)).toBeNull();
    expect(screen.queryByLabelText(/^receipt-3\.png:/)).toBeNull();

    // The member's recovery: the failed chip's existing remove control.
    fireEvent.click(
      screen.getByRole("button", { name: "Remove receipt-2.png" }),
    );
    expect(screen.queryByText(reasonCopy)).toBeNull();
    expect(screen.queryByText("receipt-2.png")).toBeNull();

    // Try again re-submits exactly the 2 remaining files under 'documents'.
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(uploads.length).toBe(2));
    const documents = uploads[1].formData.getAll("documents");
    expect(documents).toHaveLength(2);
    expect((documents[0] as File).name).toBe("receipt-1.png");
    expect((documents[1] as File).name).toBe("receipt-3.png");
  });

  it("keeps today's aggregate error + Try again, with NO chip marking, for failures without the rejection code", async () => {
    renderMissingOrders();
    await fillClaimForm();
    pickImages([pngFile("receipt-1.png"), pngFile("receipt-2.png")]);
    await submitClaim();

    await act(async () => {
      uploads[0].reject(new ApiError("The upload service fell over.", 500));
    });

    // Aggregate alert (the owner's try-again line, 13 Nov 2026) + Try again.
    expect(
      await screen.findByText(
        "Try sending again, or chat with our team on LINE.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    // No chip is marked failed — neither file is named by this failure.
    expect(screen.queryByLabelText(/^receipt-1\.png:/)).toBeNull();
    expect(screen.queryByLabelText(/^receipt-2\.png:/)).toBeNull();
  });

  it("keeps the merged cap refusal: the 6th image is refused OUT LOUD and only 5 attach", async () => {
    renderMissingOrders();
    await waitFor(() => {
      expect(
        screen.queryByRole("progressbar", { name: /Loading merchant catalog/ }),
      ).toBeNull();
    });
    pickImages([
      pngFile("receipt-1.png"),
      pngFile("receipt-2.png"),
      pngFile("receipt-3.png"),
      pngFile("receipt-4.png"),
      pngFile("receipt-5.png"),
      pngFile("receipt-6.png"),
    ]);

    expect(await screen.findByText("You can add up to 5 images.")).toBeTruthy();
    expect(screen.getByText("receipt-5.png")).toBeTruthy();
    expect(screen.queryByText("receipt-6.png")).toBeNull();
  });
});
