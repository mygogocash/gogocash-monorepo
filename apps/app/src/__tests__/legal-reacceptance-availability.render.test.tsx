import { createElement, type ReactNode } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@mobile/api/client";
import { bundledLegalDocuments } from "@mobile/legal/bundledLegalDocuments";
import type { RuntimeLegalDocument } from "@mobile/legal/runtimeLegalDocuments";

const mocks = vi.hoisted(() => ({
  captureHandledException: vi.fn(),
  get: vi.fn(),
  // #1440 — mutable so a case can put the gate on a path inside
  // `isLegalReacceptanceAllowedPath`, where the two channels must diverge.
  pathname: "/",
  post: vi.fn(),
  session: { _id: "u1", access_token: "t1" },
  termsDocument: null as RuntimeLegalDocument | null,
}));

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: true, isAuthed: true }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => mocks.session,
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
  usePathname: () => mocks.pathname,
}));

import { LegalReacceptanceGate } from "@mobile/legal/LegalReacceptanceGate";
import {
  isConsentPromptBlocked,
  resetConsentPromptBlockersForTests,
} from "@mobile/pdpa/consentPromptBlockers";
import {
  requestLegalAcceptancePrompt,
  requestLegalAcceptanceRecheck,
} from "@mobile/legal/legalAcceptanceRecheck";

const current = bundledLegalDocuments["terms-of-service"];

const requiredStatus = {
  required: true,
  grandfathered: false,
  current,
  accepted: {
    version: "2.1",
    contentSha256: "b".repeat(64),
    acceptedAt: "2026-07-01T00:00:00.000Z",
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

const matchingDocument: RuntimeLegalDocument = current;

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
    mocks.pathname = "/";
    mocks.post.mockReset();
    mocks.session = { _id: "u1", access_token: "t1" };
    mocks.termsDocument = null;
  });

  /*
   * #1440 — the two channels must disagree on an allowlisted path, and this is
   * the only place that is visible.
   *
   * `/profile/offer` is inside `isLegalReacceptanceAllowedPath`, and a guarded
   * operation there (My Offers, avatar upload) still 428s. Before this, the path
   * guard ran ahead of the prompt check, so the member got a screen saying
   * "Review and accept the current Terms to continue" whose only control re-fired
   * the same refusal forever — the remedy button had nowhere to land.
   *
   * The fix must not become a nag: the automatic re-check has to stay silent
   * here, or #1361's sticky dismissal is gone. Both halves are asserted.
   */
  describe("on a path inside the gate's allowlist", () => {
    beforeEach(() => {
      mocks.pathname = "/profile/offer";
      mocks.termsDocument = matchingDocument;
      mocks.get.mockResolvedValue(requiredStatus);
      mocks.post.mockResolvedValue({ recorded: true });
    });

    it("stays silent for the automatic re-check, so a dismissal keeps holding", async () => {
      renderGate();

      act(() => {
        requestLegalAcceptanceRecheck();
      });

      await waitFor(() => expect(screen.getByTestId("app-content")).toBeTruthy());
      expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull();
    });

    it("shows the notice when the member asks for it, so the remedy lands", async () => {
      renderGate();

      await waitFor(() => expect(screen.getByTestId("app-content")).toBeTruthy());
      expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull();

      act(() => {
        requestLegalAcceptancePrompt();
      });

      await waitFor(() =>
        expect(screen.getByTestId("legal-reacceptance-notice")).toBeTruthy(),
      );
      // Still non-blocking, and it is a real accept path — not just a notice.
      expect(screen.getByTestId("app-content")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Accept now" })).toBeTruthy();
    });
  });

  // #2511 — authenticated app content must render while acceptance-status is
  // in flight. A hanging status fetch must not replace the tree with a wall.
  it("keeps the app usable while the acceptance status is loading", () => {
    mocks.get.mockReturnValue(new Promise(() => undefined));

    renderGate();

    expect(screen.getByTestId("app-content")).toBeTruthy();
    expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  // These are exactly the causes that used to share one PostHog issue: the gate
  // re-arms on an interval, prod web has no public source maps, so every one of
  // them grouped on the same minified frame and the issue could never be
  // resolved. The fingerprints below are what separate them.
  //
  // #1783 — the offline row moved OUT of this table on purpose. It is the one
  // cause that is not a defect, and it is asserted below as reported to nobody.
  it.each([
    [
      "upstream outage",
      new ApiError("Service Unavailable", 503),
      "legal_reacceptance_status_failed:server:503",
    ],
    [
      "unexpected parsing failure",
      new Error("parse blew up"),
      "legal_reacceptance_status_failed:unknown",
    ],
  ])(
    "keeps the app usable after an %s and reports it under its own fingerprint",
    async (_label, error, fingerprint) => {
      mocks.get.mockRejectedValue(error);

      renderGate();

      expect(screen.getByTestId("app-content")).toBeTruthy();
      await waitFor(() =>
        expect(mocks.captureHandledException).toHaveBeenCalledWith(
          error,
          expect.objectContaining({
            feature: "legal-reacceptance",
            step: "acceptance-status",
            $exception_fingerprint: fingerprint,
          }),
        ),
      );
      expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull();
    },
  );

  /*
   * #1783 — this poll re-arms every 60s and on every AppState→active, so a
   * member who loses signal produces a status-0 failure on every tick. The gate
   * handles it: the app stays usable, and the API still enforces current Terms
   * on classified operations. Reporting it as an exception cleared
   * `error_blast_radius_users` (3+ users/day) and auto-filed a GitHub issue
   * titled "ApiError: Network request failed" that named no defect and could
   * never be resolved.
   *
   * The rate is not lost — the shared API client emits `api_request_failed` with
   * `status_code: 0` for exactly these. Only the $exception goes away.
   */
  it("does not report an offline status poll as an exception", async () => {
    mocks.get.mockRejectedValue(
      new ApiError("Network request failed", 0, "NETWORK_ERROR"),
    );

    renderGate();

    // The app must still be usable, which is the reason this is not a defect.
    expect(screen.getByTestId("app-content")).toBeTruthy();
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    expect(mocks.captureHandledException).not.toHaveBeenCalled();
    expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull();
  });

  it("does not report an expired-session status poll as an exception", async () => {
    mocks.get.mockRejectedValue(new ApiError("Unauthorized", 401));

    renderGate();

    expect(screen.getByTestId("app-content")).toBeTruthy();
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    expect(mocks.captureHandledException).not.toHaveBeenCalled();
    expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull();
  });

  // #2511 — Accept stays disabled until the loaded document matches the
  // server target. That is not permission to hide the app: the notice is a
  // reminder, and "Not now" still works.
  it("shows a dismissible notice without inventing acceptance evidence", async () => {
    mocks.get.mockResolvedValue(requiredStatus);
    mocks.post.mockResolvedValue({ recorded: true });

    renderGate();

    await waitFor(() =>
      expect(screen.getByTestId("legal-reacceptance-notice")).toBeTruthy(),
    );
    expect(screen.getByTestId("app-content")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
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

    await waitFor(() =>
      expect(mocks.post).toHaveBeenCalledWith(
        "/legal-documents/terms/declines",
        {
          contentSha256: current.contentSha256,
          version: current.version,
        },
        undefined,
        {
          expectedSessionIdentity: { accessToken: "t1", accountId: "u1" },
        },
      ),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull(),
    );
    expect(screen.getByTestId("app-content")).toBeTruthy();
  });

  // Owner default 2026-09-27: the native first-run consent alert waits while
  // the Terms notice is on screen, and may show once it is gone.
  it("holds the first-run consent prompt while the Terms notice shows, and releases it after Not now", async () => {
    resetConsentPromptBlockersForTests();
    mocks.get.mockResolvedValue(requiredStatus);
    mocks.post.mockResolvedValue({ recorded: true });

    renderGate();

    await waitFor(() =>
      expect(screen.getByTestId("legal-reacceptance-notice")).toBeTruthy(),
    );
    expect(isConsentPromptBlocked()).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));

    await waitFor(() =>
      expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull(),
    );
    expect(isConsentPromptBlocked()).toBe(false);
  });

  /*
   * The session's first status fetch is the one most likely to find a notice:
   * sign-in lands on Home, Home settles, and the consent alert would open
   * while the answer is still in flight, with the Terms notice arriving on top
   * of it. The hold covers every fetch while the gate applies.
   */
  it("first fetch in flight after sign-in holds the prompt", async () => {
    resetConsentPromptBlockersForTests();
    let release: (status: unknown) => void = () => {};
    mocks.get.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );

    renderGate();
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(1));
    expect(isConsentPromptBlocked()).toBe(true);

    await act(async () => {
      release(acceptedStatus);
    });
    await waitFor(() => expect(isConsentPromptBlocked()).toBe(false));
    expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull();
  });

  /*
   * A network that never answers (captive portal, a stalled proxy) must not
   * hold the consent alert and the push pre-prompt forever through the
   * loading hold. The fetch is bounded (10 s) and lands in the existing error
   * state: no Terms notice, the hold released, nothing filed as a defect.
   */
  it("a status fetch that never answers ends at the timeout: hold released, no notice, not reported", async () => {
    vi.useFakeTimers();
    try {
      resetConsentPromptBlockersForTests();
      mocks.get.mockImplementation(() => new Promise(() => {}));

      renderGate();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(mocks.get).toHaveBeenCalledTimes(1);
      expect(isConsentPromptBlocked()).toBe(true);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(9_999);
      });
      expect(isConsentPromptBlocked()).toBe(true);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(isConsentPromptBlocked()).toBe(false);
      expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull();
      expect(screen.queryByTestId("legal-prompt-unavailable-notice")).toBeNull();
      expect(screen.getByTestId("app-content")).toBeTruthy();
      expect(mocks.captureHandledException).not.toHaveBeenCalled();
      // The hung request itself is cancelled, not left running.
      const options = mocks.get.mock.calls[0]?.[1] as
        | { signal?: AbortSignal }
        | undefined;
      expect(options?.signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a member-requested prompt whose status fetch never answers gets the unavailable notice at the timeout", async () => {
    vi.useFakeTimers();
    try {
      mocks.get.mockImplementation(() => new Promise(() => {}));

      renderGate();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      act(() => {
        requestLegalAcceptancePrompt();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(screen.getByTestId("legal-prompt-unavailable-notice")).toBeTruthy();
      expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  /*
   * Every re-poll (the 60s interval, AppState -> active, the recheck channel)
   * drops the gate to `loading` for the length of the fetch. A notice that was
   * showing comes straight back when it resolves, so the hold must not lapse in
   * between — or the OS consent alert opens and the notice returns underneath.
   */
  it("keeps holding the consent prompt while a showing notice is re-polled", async () => {
    resetConsentPromptBlockersForTests();
    mocks.get.mockResolvedValue(requiredStatus);
    renderGate();
    await waitFor(() =>
      expect(screen.getByTestId("legal-reacceptance-notice")).toBeTruthy(),
    );
    expect(isConsentPromptBlocked()).toBe(true);

    let release: (status: unknown) => void = () => {};
    mocks.get.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await act(async () => {
      requestLegalAcceptanceRecheck();
    });
    expect(mocks.get).toHaveBeenCalledTimes(2);
    expect(isConsentPromptBlocked()).toBe(true);

    await act(async () => {
      release(requiredStatus);
    });
    await waitFor(() =>
      expect(screen.getByTestId("legal-reacceptance-notice")).toBeTruthy(),
    );
    expect(isConsentPromptBlocked()).toBe(true);
  });

  it("releases the hold when a re-poll finds the Terms no longer need accepting", async () => {
    resetConsentPromptBlockersForTests();
    mocks.get.mockResolvedValue(requiredStatus);
    renderGate();
    await waitFor(() =>
      expect(screen.getByTestId("legal-reacceptance-notice")).toBeTruthy(),
    );

    mocks.get.mockResolvedValue(acceptedStatus);
    await act(async () => {
      requestLegalAcceptanceRecheck();
    });
    await waitFor(() =>
      expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull(),
    );
    expect(isConsentPromptBlocked()).toBe(false);
  });

  it("does not hold the consent prompt when no Terms acceptance is required", async () => {
    resetConsentPromptBlockersForTests();
    mocks.get.mockResolvedValue(acceptedStatus);

    renderGate();

    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull();
    expect(isConsentPromptBlocked()).toBe(false);
  });

  /*
   * #1398 — the soft-lock. #1361 made the reminder dismissible, which is right:
   * a Terms update must not block the app. But a member who dismissed it and
   * then tapped Shop Now hit a 428 wall whose only copy was "try again later",
   * with no route back to the prompt they had waved away.
   *
   * `requestLegalAcceptancePrompt` is that route, and it is member-initiated
   * only.
   */
  it("re-opens a dismissed notice when the member asks for the Terms prompt", async () => {
    mocks.termsDocument = matchingDocument;
    mocks.get.mockResolvedValue(requiredStatus);
    mocks.post.mockResolvedValue({ recorded: true });

    renderGate();

    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    await waitFor(() =>
      expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull(),
    );

    act(() => {
      requestLegalAcceptancePrompt();
    });

    await waitFor(() =>
      expect(screen.getByTestId("legal-reacceptance-notice")).toBeTruthy(),
    );
    // Re-opening is not permission to block: the app stays mounted underneath,
    // and the accept/decline UI is still the notice's, not a second surface.
    expect(screen.getByTestId("app-content")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Accept now" })).toBeTruthy();
  });

  /*
   * #1398 — the dead end one layer down.
   *
   * A member tapped "Review Terms now" on the mint wall; the wall came down and
   * the gate took the request. If the status refetch then fails, the gate's
   * `error` state renders nothing but `children` — so the member tapped a
   * remedy and observed no notice, no wall and no explanation: exactly the
   * dead-end class this work exists to remove. Silence is the right answer for
   * the automatic paths (#1359: navigation must not depend on legal-service
   * availability) and the wrong one here, because somebody is waiting.
   */
  it("tells the member when a prompt they asked for cannot be produced", async () => {
    mocks.get.mockRejectedValue(new ApiError("Service Unavailable", 503));

    renderGate();

    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("legal-prompt-unavailable-notice")).toBeNull();

    act(() => {
      requestLegalAcceptancePrompt();
    });

    await screen.findByTestId("legal-prompt-unavailable-notice");
    // Non-blocking, like every other legal surface: the app stays usable.
    expect(screen.getByTestId("app-content")).toBeTruthy();
    // No Accept button: no revision resolved, so offering one would build a
    // second dead end. It offers the re-check and the document instead.
    expect(screen.queryByRole("button", { name: "Accept now" })).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Read Terms of Service" })
        .getAttribute("href"),
    ).toBe("/terms-of-service");

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(3));

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() =>
      expect(screen.queryByTestId("legal-prompt-unavailable-notice")).toBeNull(),
    );
  });

  // The same failure with nobody waiting on it stays silent. An automatic
  // recheck fires from the API client on every 428; surfacing a warning there
  // would put a legal-service outage in front of every member on every screen.
  it("stays silent when an automatic recheck hits the same failure", async () => {
    mocks.get.mockRejectedValue(new ApiError("Service Unavailable", 503));

    renderGate();

    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(1));

    act(() => {
      requestLegalAcceptanceRecheck();
    });

    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("legal-prompt-unavailable-notice")).toBeNull();
    expect(screen.getByTestId("app-content")).toBeTruthy();
  });

  // When the refetch succeeds the real remedy renders and the warning must not.
  it("shows the acceptance notice, not the warning, when the prompt succeeds", async () => {
    mocks.termsDocument = matchingDocument;
    mocks.get.mockResolvedValue(requiredStatus);
    mocks.post.mockResolvedValue({ recorded: true });

    renderGate();

    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    await waitFor(() =>
      expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull(),
    );

    act(() => {
      requestLegalAcceptancePrompt();
    });

    await screen.findByTestId("legal-reacceptance-notice");
    expect(screen.queryByTestId("legal-prompt-unavailable-notice")).toBeNull();
  });

  /*
   * The negative twin, and the guard on #1361. The recheck channel fires
   * automatically from the API client on EVERY 428 — if it could also clear the
   * dismissal, the notice would re-appear on every guarded request and the
   * non-blocking reminder would become a nag.
   */
  it("leaves a dismissed notice dismissed for an automatic acceptance recheck", async () => {
    mocks.termsDocument = matchingDocument;
    mocks.get.mockResolvedValue(requiredStatus);
    mocks.post.mockResolvedValue({ recorded: true });

    renderGate();

    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    await waitFor(() =>
      expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull(),
    );

    act(() => {
      requestLegalAcceptanceRecheck();
    });

    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull();
    expect(screen.getByTestId("app-content")).toBeTruthy();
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
    expect(
      screen.queryByText(/Acceptance is temporarily unavailable/),
    ).toBeNull();
    fireEvent.click(acceptButton);

    await waitFor(() =>
      expect(mocks.post).toHaveBeenCalledWith(
        "/legal-documents/terms/acceptances",
        {
          contentSha256: current.contentSha256,
          version: current.version,
        },
        undefined,
        {
          expectedSessionIdentity: { accessToken: "t1", accountId: "u1" },
        },
      ),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull(),
    );
    expect(screen.getByTestId("app-content")).toBeTruthy();
  });

  // #1373 / #1390 — a legacy 2.1 acceptance carries no hash and no timestamp.
  // The client used to throw on that payload, dropping the gate into its error
  // state, which hid the only surface that can clear `required`. The API then
  // kept refusing mints with a 428 (`affiliate_mint_fallback:terms_required`).
  it("offers acceptance to a legacy hashless account instead of failing closed", async () => {
    mocks.termsDocument = matchingDocument;
    mocks.get.mockResolvedValue({
      required: true,
      grandfathered: false,
      current,
      accepted: { version: "2.1", contentSha256: null, acceptedAt: null },
    });
    mocks.post.mockResolvedValue(acceptedStatus);

    renderGate();

    const acceptButton = await screen.findByRole("button", {
      name: "Accept now",
    });
    expect(acceptButton.getAttribute("aria-disabled")).not.toBe("true");
    expect(mocks.captureHandledException).not.toHaveBeenCalled();

    fireEvent.click(acceptButton);

    await waitFor(() =>
      expect(mocks.post).toHaveBeenCalledWith(
        "/legal-documents/terms/acceptances",
        { contentSha256: current.contentSha256, version: current.version },
        undefined,
        { expectedSessionIdentity: { accessToken: "t1", accountId: "u1" } },
      ),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull(),
    );
  });

  it("reports the rejected field of a malformed acceptance payload", async () => {
    mocks.get.mockResolvedValue({
      required: true,
      grandfathered: false,
      current,
      accepted: {
        version: "2.1",
        contentSha256: "z".repeat(64),
        acceptedAt: null,
      },
    });

    renderGate();

    expect(screen.getByTestId("app-content")).toBeTruthy();
    await waitFor(() =>
      expect(mocks.captureHandledException).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Accepted terms revision is invalid.",
        }),
        expect.objectContaining({
          feature: "legal-reacceptance",
          step: "acceptance-status",
          accepted_sha_present: true,
          accepted_sha_valid: false,
          accepted_at_present: false,
          accepted_version_valid: true,
          required: true,
          grandfathered: false,
        }),
      ),
    );
  });

  it("keeps the reminder open when the decline decision cannot be recorded", async () => {
    const error = new ApiError("Service Unavailable", 503);
    mocks.termsDocument = matchingDocument;
    mocks.get.mockResolvedValue(requiredStatus);
    mocks.post.mockRejectedValue(error);

    renderGate();

    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));

    await screen.findByText(/We could not record your choice/);
    expect(screen.getByTestId("legal-reacceptance-notice")).toBeTruthy();
    expect(mocks.captureHandledException).toHaveBeenCalledWith(error, {
      feature: "legal-reacceptance",
      step: "record-decline",
    });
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

  it("ignores a previous session's acceptance completion", async () => {
    let resolveAcceptance!: (value: typeof acceptedStatus) => void;
    mocks.termsDocument = matchingDocument;
    mocks.get.mockResolvedValue(requiredStatus);
    mocks.post.mockReturnValue(
      new Promise<typeof acceptedStatus>((resolve) => {
        resolveAcceptance = resolve;
      }),
    );
    const rendered = renderGate();

    fireEvent.click(await screen.findByRole("button", { name: "Accept now" }));
    mocks.session = { _id: "u2", access_token: "t2" };
    rendered.rerender(
      createElement(
        LegalReacceptanceGate,
        null,
        createElement("span", { "data-testid": "app-content" }, "app"),
      ),
    );
    await screen.findByTestId("legal-reacceptance-notice");

    resolveAcceptance(acceptedStatus);

    await waitFor(() =>
      expect(screen.getByTestId("legal-reacceptance-notice")).toBeTruthy(),
    );
    expect(
      screen
        .getByRole("button", { name: "Accept now" })
        .getAttribute("aria-disabled"),
    ).not.toBe("true");
  });
});
