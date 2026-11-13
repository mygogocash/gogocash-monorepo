import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// #1861 slice 2 — the NATIVE face of the evidence flag. The render harness is
// react-native-web, so Platform.OS can never be "ios"/"android" here; the
// per-platform truth lives in the pure resolver matrix
// (missing-order-evidence-flag.test.ts: value "1" + ios/android -> false).
// This suite forces that native answer through the flag's module seam — env
// var SET, resolver answering false — and proves the SCREEN keeps rendering
// the unavailable notice with no picker, exactly what a store build would show.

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

vi.mock("@mobile/config/featureFlags", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/config/featureFlags")>();
  return {
    ...actual,
    // What resolveMissingOrderEvidenceUploadEnabled("1", "ios"|"android")
    // returns — asserted against the REAL resolver below so this seam can
    // never drift from the pure function it stands in for.
    isMissingOrderEvidenceUploadEnabled: () => false,
  };
});

import { CustomerMissingOrdersScreen } from "@mobile/screens/CustomerMissingOrdersScreen";
import { ToastProvider } from "@mobile/components/Toast";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE } from "@mobile/account/missingOrderResource";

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

beforeEach(() => {
  vi.mocked(getSharedMobileApiClient).mockReset();
  vi.mocked(getSharedMobileApiClient).mockResolvedValue({
    get: vi.fn(() => Promise.resolve({ data: [] })),
    post: vi.fn(() =>
      Promise.resolve({ data: [], limit: 10, page: 1, total: 0, totalPages: 0 }),
    ),
    postFormData: vi.fn(),
    postFormDataWithProgress: vi.fn(),
  } as never);
  vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
  vi.stubEnv("EXPO_PUBLIC_MISSING_ORDER_EVIDENCE", "1");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("CustomerMissingOrdersScreen — evidence flag on native (seam-forced)", () => {
  it("the seam mirrors the real resolver: '1' on ios/android is OFF", async () => {
    const { resolveMissingOrderEvidenceUploadEnabled } = await vi.importActual<
      typeof import("@mobile/config/featureFlags")
    >("@mobile/config/featureFlags");
    expect(resolveMissingOrderEvidenceUploadEnabled("1", "ios")).toBe(false);
    expect(resolveMissingOrderEvidenceUploadEnabled("1", "android")).toBe(
      false,
    );
  });

  // Owner pick A, 13 Nov 2026: the receipt box is hidden while uploads are off.
  it("hides the receipt box, never the picker, even with the env flag set", () => {
    renderMissingOrders();

    expect(screen.queryByText("Receipt upload unavailable")).toBeNull();
    expect(
      screen.queryByText(MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE),
    ).toBeNull();
    expect(screen.queryByLabelText("Add images")).toBeNull();
  });
});
