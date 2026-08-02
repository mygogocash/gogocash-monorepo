import { createElement, type ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@mobile/api/client";
import type { RuntimeLegalDocument } from "@mobile/legal/runtimeLegalDocuments";

const mocks = vi.hoisted(() => ({
  captureHandledException: vi.fn(),
  get: vi.fn(),
  post: vi.fn(),
  termsDocument: null as RuntimeLegalDocument | null,
}));

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: true, isAuthed: true }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({ _id: "u1", access_token: "t1" }),
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "http://x",
  }),
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({
    get: mocks.get,
    post: mocks.post,
  }),
}));

vi.mock("@mobile/legal/useRuntimeLegalDocument", () => ({
  useRuntimeLegalDocument: () => ({
    document: mocks.termsDocument,
    refresh: vi.fn(),
    status: mocks.termsDocument ? "ready" : "unavailable",
  }),
}));

vi.mock("@mobile/observability/client", () => ({
  captureHandledException: mocks.captureHandledException,
}));

vi.mock("expo-router", () => ({
  Link: ({ children, href }: { children: ReactNode; href: string }) =>
    createElement("a", { href }, children),
  usePathname: () => "/",
}));

import { LegalReacceptanceGate } from "@mobile/legal/LegalReacceptanceGate";

const current = {
  version: "2.3",
  contentSha256: "a".repeat(64),
  effectiveAt: "2026-09-01T00:00:00.000Z",
};

const requiredStatus = {
  required: true,
  grandfathered: false,
  current,
  accepted: {
    version: "2.2",
    contentSha256: "b".repeat(64),
    acceptedAt: "2026-08-01T00:00:00.000Z",
  },
};

const acceptedStatus = {
  required: false,
  grandfathered: false,
  current,
  accepted: {
    version: current.version,
    contentSha256: current.contentSha256,
    acceptedAt: "2026-09-01T01:00:00.000Z",
  },
};

const matchingDocument: RuntimeLegalDocument = {
  ...current,
  markdown: "# Terms of Service\n\n# เงื่อนไขการใช้งาน",
  publishedAt: "2026-09-01T00:00:00.000Z",
  slug: "terms-of-service",
};

const renderGate = () =>
  render(
    createElement(
      LegalReacceptanceGate,
      null,
      createElement("span", { "data-testid": "app-content" }, "app"),
    ),
  );

describe("LegalReacceptanceGate availability handling", () => {
  beforeEach(() => {
    mocks.captureHandledException.mockReset();
    mocks.get.mockReset();
    mocks.post.mockReset();
    mocks.termsDocument = null;
  });

  it("keeps the app usable while the acceptance status is loading", () => {
    mocks.get.mockReturnValue(new Promise(() => undefined));

    renderGate();

    expect(screen.getByTestId("app-content")).toBeTruthy();
    expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull();
  });

  it.each([
    ["upstream outage", new ApiError("Service Unavailable", 503)],
    [
      "offline device",
      new ApiError("Network request failed", 0, "NETWORK_ERROR"),
    ],
    ["expired session", new ApiError("Unauthorized", 401)],
    ["unexpected parsing failure", new Error("parse blew up")],
  ])("keeps the app usable after an %s", async (_label, error) => {
    mocks.get.mockRejectedValue(error);

    renderGate();

    expect(screen.getByTestId("app-content")).toBeTruthy();
    await waitFor(() =>
      expect(mocks.captureHandledException).toHaveBeenCalledWith(error, {
        feature: "legal-reacceptance",
        step: "acceptance-status",
      }),
    );
    expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull();
  });

  it("shows a dismissible notice without inventing acceptance evidence", async () => {
    mocks.get.mockResolvedValue(requiredStatus);

    renderGate();

    await waitFor(() =>
      expect(screen.getByTestId("legal-reacceptance-notice")).toBeTruthy(),
    );
    expect(screen.getByTestId("app-content")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Read Terms of Service" })
        .getAttribute("href"),
    ).toBe("/terms-of-service");
    expect(
      screen
        .getByRole("button", { name: "Accept now" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      screen.getByText(/Acceptance is temporarily unavailable/),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));

    expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull();
    expect(screen.getByTestId("app-content")).toBeTruthy();
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("records only the exact loaded revision while keeping the app mounted", async () => {
    mocks.termsDocument = matchingDocument;
    mocks.get.mockResolvedValue(requiredStatus);
    mocks.post.mockResolvedValue(acceptedStatus);

    renderGate();

    const acceptButton = await screen.findByRole("button", {
      name: "Accept now",
    });
    expect(acceptButton.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(acceptButton);

    await waitFor(() =>
      expect(mocks.post).toHaveBeenCalledWith(
        "/legal-documents/terms/acceptances",
        {
          contentSha256: current.contentSha256,
          version: current.version,
        },
      ),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull(),
    );
    expect(screen.getByTestId("app-content")).toBeTruthy();
  });

  it("keeps the app and reminder usable when recording acceptance fails", async () => {
    const error = new ApiError("Service Unavailable", 503);
    mocks.termsDocument = matchingDocument;
    mocks.get.mockResolvedValue(requiredStatus);
    mocks.post.mockRejectedValue(error);

    renderGate();

    fireEvent.click(await screen.findByRole("button", { name: "Accept now" }));

    await screen.findByText(/We could not record your acceptance/);
    expect(screen.getByTestId("app-content")).toBeTruthy();
    expect(screen.getByTestId("legal-reacceptance-notice")).toBeTruthy();
    expect(mocks.captureHandledException).toHaveBeenCalledWith(error, {
      feature: "legal-reacceptance",
      step: "record-acceptance",
    });
  });
});
