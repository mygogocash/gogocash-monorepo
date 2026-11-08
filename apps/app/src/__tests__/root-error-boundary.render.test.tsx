import { Component, createElement, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

// The root ErrorBoundary for the member web app (#5673). expo-router wraps the
// root layout in its `Try` only when `app/_layout.tsx` exports a truthy
// `ErrorBoundary` (expo-router 58.0.29 build/useScreens.js `fromImport`). These
// tests mount the real boundary and the real root layout module; only the
// browser navigation calls, Sentry and the root layout's module-scope side
// effects are replaced.

const reloadSpy = vi.hoisted(() => vi.fn());
const goHomeSpy = vi.hoisted(() => vi.fn());
const captureSpy = vi.hoisted(() => vi.fn());

vi.mock("@mobile/observability/client", () => ({
  captureHandledException: captureSpy,
}));

vi.mock("@mobile/navigation/staleChunkRecovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/navigation/staleChunkRecovery")>()),
  goHomeWebLocation: goHomeSpy,
  reloadWebLocation: reloadSpy,
}));

// expo-router's own default screen: English, prints error.message, offers an
// in-memory Retry. Present so the test can prove the member never sees it.
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ErrorBoundary: ({ error }: { error: Error }) =>
    createElement("span", null, `Something went wrong ${error.message}`),
}));

// Root layout module-scope side effects (host redirects, mini-app logins,
// referral capture) and its provider tree are irrelevant to which
// ErrorBoundary it exports.
const passthrough = ({ children }: { children?: ReactNode }) => children ?? null;
vi.mock("@mobile/auth/CanonicalWebHostRedirect", () => ({ CanonicalWebHostRedirect: () => null }));
vi.mock("@mobile/auth/canonicalWebOrigin", () => ({ redirectWebAliasToCanonicalHost: vi.fn() }));
vi.mock("@mobile/auth/lineLogin", () => ({ redirectLineAuthReturnToCallbackRoute: vi.fn() }));
vi.mock("@mobile/auth/lineMiniApp", () => ({
  lockLineMiniAppViewport: vi.fn(),
  startLineMiniAppAutoLogin: vi.fn(async () => undefined),
  startLineMiniAppSessionKeepAlive: vi.fn(),
}));
vi.mock("@mobile/auth/minipaySiwe", () => ({ startMiniPaySiweAutoLogin: vi.fn(async () => undefined) }));
vi.mock("@mobile/auth/telegramMiniApp", () => ({
  startTelegramMiniAppAutoLogin: vi.fn(async () => undefined),
}));
vi.mock("@mobile/auth/pendingReferral", () => ({
  setReferralLandAnalytics: vi.fn(),
  setReferralLandRecorder: vi.fn(),
  startReferralCapture: vi.fn(),
}));
vi.mock("@mobile/auth/referralLinkOpen", () => ({ reportReferralLinkOpen: vi.fn() }));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: false, ready: true }),
}));
vi.mock("@mobile/analytics/events", () => ({ trackReferralInviteLanded: vi.fn() }));
vi.mock("@mobile/lib/hapticsPreference", () => ({ hydrateHapticsPreference: vi.fn(async () => undefined) }));
vi.mock("@mobile/security/imageDownloadDeterrent", () => ({ startImageDownloadDeterrent: vi.fn() }));
vi.mock("@mobile/components/CustomerDesktopRouteChrome", () => ({
  CustomerDesktopRouteChrome: passthrough,
}));
vi.mock("@mobile/providers/AppProviders", () => ({ AppProviders: passthrough }));
vi.mock("@mobile/webmcp/WebMcpRoot", () => ({ WebMcpRoot: () => null }));
vi.mock("@mobile/widgets/HomeWidgetBridge", () => ({ HomeWidgetBridge: () => null }));
vi.mock("@mobile/theme/ThemeProvider", () => ({
  ThemedStatusBar: () => null,
  useThemeColors: () => ({}),
}));

const CHUNK = "https://app.gogocash.co/_expo/static/js/web/shops-aaaa1111.js";
const RAW_RENDER_MESSAGE = "Cannot read properties of undefined (reading 'balance')";

function staleChunkError(): Error {
  const error = new Error(`Loading module ${CHUNK} failed.\n(error: ${CHUNK})`) as Error & {
    request?: string;
  };
  error.name = "AsyncRequireError";
  error.request = CHUNK;
  return error;
}

const COPY = {
  errorTitle: "We could not load this page",
  errorBody: "Something went wrong. Please try again.",
  offlineTitle: "You are offline",
  offlineBody: "Reconnect to the internet, then try again.",
  tryAgain: "Try again",
  goHome: "Go to Home",
} as const;

const retry = () => Promise.resolve();

async function loadBoundaryModule() {
  return import("@mobile/navigation/RootErrorBoundary");
}

async function webBoundary() {
  const mod = await loadBoundaryModule();
  expect(mod.RootErrorBoundary).toBeDefined();
  return mod.RootErrorBoundary!;
}

function restoreProperty(target: object, key: string, descriptor: PropertyDescriptor | undefined) {
  if (descriptor) {
    Object.defineProperty(target, key, descriptor);
  } else {
    delete (target as Record<string, unknown>)[key];
  }
}

const sessionStorageDescriptor = Object.getOwnPropertyDescriptor(window, "sessionStorage");
const onLineDescriptor = Object.getOwnPropertyDescriptor(window.navigator, "onLine");

beforeEach(() => {
  reloadSpy.mockReset();
  goHomeSpy.mockReset();
  captureSpy.mockReset();
  window.sessionStorage.clear();
  globalThis.localStorage.removeItem("gogocash.locale");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  restoreProperty(window, "sessionStorage", sessionStorageDescriptor);
  restoreProperty(window.navigator, "onLine", onLineDescriptor);
  vi.restoreAllMocks();
});

describe("root error boundary on web > stale chunk", () => {
  it("given a stale chunk and working sessionStorage > then reloads the page once, shows nothing and reports nothing", async () => {
    const Boundary = await webBoundary();
    const { container } = render(<Boundary error={staleChunkError()} retry={retry} />);

    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe("");
    expect(captureSpy).not.toHaveBeenCalled();
  });

  it("given the same chunk is still missing after the reload > then shows the fallback instead of reloading again, and reports it", async () => {
    const Boundary = await webBoundary();
    render(<Boundary error={staleChunkError()} retry={retry} />);
    cleanup();

    // The reloaded page hits the same missing chunk.
    const again = staleChunkError();
    render(<Boundary error={again} retry={retry} />);

    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByText(COPY.errorTitle)).toBeTruthy();
    expect(captureSpy).toHaveBeenCalledTimes(1);
    expect(captureSpy).toHaveBeenCalledWith(
      again,
      expect.objectContaining({
        stale_chunk_recovery: "already-tried",
        surface: "root_error_boundary",
      }),
    );
    expect(document.body.textContent).not.toContain(CHUNK);
  });

  it("given sessionStorage is unavailable > then does not reload, shows the fallback and reports it", async () => {
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      get() {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    const Boundary = await webBoundary();
    const error = staleChunkError();
    render(<Boundary error={error} retry={retry} />);

    expect(reloadSpy).not.toHaveBeenCalled();
    expect(screen.getByText(COPY.errorTitle)).toBeTruthy();
    expect(captureSpy).toHaveBeenCalledWith(
      error,
      expect.objectContaining({ stale_chunk_recovery: "no-guard" }),
    );
  });

  it("given the browser is offline > then does not reload or report, and says the member is offline", async () => {
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => false });
    const Boundary = await webBoundary();
    render(<Boundary error={staleChunkError()} retry={retry} />);

    expect(reloadSpy).not.toHaveBeenCalled();
    expect(captureSpy).not.toHaveBeenCalled();
    expect(screen.getByText(COPY.offlineTitle)).toBeTruthy();
    expect(screen.getByText(COPY.offlineBody)).toBeTruthy();
    expect(window.sessionStorage.length).toBe(0);
  });
});

describe("root error boundary on web > any other render error", () => {
  it("given a render error that is not a stale chunk > then reports it once, shows the plain fallback and never the raw error", async () => {
    const Boundary = await webBoundary();
    const error = new TypeError(RAW_RENDER_MESSAGE);
    render(<Boundary error={error} retry={retry} />);

    expect(reloadSpy).not.toHaveBeenCalled();
    expect(captureSpy).toHaveBeenCalledTimes(1);
    expect(captureSpy).toHaveBeenCalledWith(error, {
      stale_chunk_recovery: "not-stale",
      surface: "root_error_boundary",
    });
    expect(screen.getByText(COPY.errorTitle)).toBeTruthy();
    expect(screen.getByText(COPY.errorBody)).toBeTruthy();
    expect(document.body.textContent).not.toContain(RAW_RENDER_MESSAGE);
    expect(document.body.textContent).not.toContain("Something went wrong Cannot");
  });

  it("given the boundary re-renders with the same error > then it is reported once, and a new error is reported again", async () => {
    const Boundary = await webBoundary();
    const first = new Error(RAW_RENDER_MESSAGE);
    const { rerender } = render(<Boundary error={first} retry={retry} />);
    rerender(<Boundary error={first} retry={() => Promise.resolve()} />);
    expect(captureSpy).toHaveBeenCalledTimes(1);

    const second = new Error("another crash");
    rerender(<Boundary error={second} retry={retry} />);
    expect(captureSpy).toHaveBeenCalledTimes(2);
    expect(captureSpy).toHaveBeenLastCalledWith(second, expect.anything());
  });

  it("given the fallback > then Try again reloads the whole page and Go to Home leaves for /", async () => {
    const Boundary = await webBoundary();
    render(<Boundary error={new Error(RAW_RENDER_MESSAGE)} retry={retry} />);

    fireEvent.click(screen.getByRole("button", { name: COPY.tryAgain }));
    expect(reloadSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: COPY.goHome }));
    expect(goHomeSpy).toHaveBeenCalledTimes(1);
  });

  it.each(["th", "vi"] as const)(
    "given the member's language is %s > then the fallback is in that language",
    async (locale) => {
      globalThis.localStorage.setItem("gogocash.locale", locale);
      const Boundary = await webBoundary();
      render(<Boundary error={new Error(RAW_RENDER_MESSAGE)} retry={retry} />);

      for (const english of [COPY.errorTitle, COPY.errorBody, COPY.tryAgain, COPY.goHome]) {
        const translated = translateCopy(english, locale);
        expect(translated, `${english} has no ${locale} copy`).not.toBe(english);
        expect(screen.getByText(translated)).toBeTruthy();
      }
      expect(screen.queryByText(COPY.errorTitle)).toBeNull();
    },
  );

  it.each(["th", "vi"] as const)("given %s > then the offline fallback is translated too", (locale) => {
    for (const english of [COPY.offlineTitle, COPY.offlineBody]) {
      expect(translateCopy(english, locale)).not.toBe(english);
    }
  });
});

describe("root error boundary on native", () => {
  class OuterCatcher extends Component<
    { children: ReactNode; onCatch: (error: unknown) => void },
    { caught: boolean }
  > {
    state = { caught: false };
    static getDerivedStateFromError() {
      return { caught: true };
    }
    componentDidCatch(error: unknown) {
      this.props.onCatch(error);
    }
    render() {
      return this.state.caught ? <span data-testid="outer-caught" /> : this.props.children;
    }
  }

  async function loadAsNative(os: "ios" | "android") {
    vi.resetModules();
    vi.doMock("react-native", async (importOriginal) => {
      const actual = await importOriginal<typeof import("react-native")>();
      return { ...actual, Platform: { ...actual.Platform, OS: os } };
    });
    try {
      return {
        boundary: await loadBoundaryModule(),
        layout: await import("../../app/_layout"),
      };
    } finally {
      vi.doUnmock("react-native");
    }
  }

  it.each(["ios", "android"] as const)(
    "%s: the root layout exports no ErrorBoundary, so expo-router adds no Try and a render crash stays fatal as before",
    async (os) => {
      const { boundary, layout } = await loadAsNative(os);
      expect(boundary.RootErrorBoundary).toBeUndefined();
      expect((layout as { ErrorBoundary?: unknown }).ErrorBoundary).toBeUndefined();
    },
  );

  it("ios: if the web boundary is ever mounted on native > then it rethrows the same error, never reloads and never reports", async () => {
    const { boundary } = await loadAsNative("ios");
    const error = new Error(RAW_RENDER_MESSAGE);
    const caught: unknown[] = [];
    render(
      <OuterCatcher onCatch={(value) => caught.push(value)}>
        <boundary.WebRootErrorBoundary error={error} retry={retry} />
      </OuterCatcher>,
    );

    expect(caught[0]).toBe(error);
    expect(screen.getByTestId("outer-caught")).toBeTruthy();
    expect(reloadSpy).not.toHaveBeenCalled();
    expect(captureSpy).not.toHaveBeenCalled();
  });
});

describe("root layout wiring on web", () => {
  it("exports the web root boundary as the layout's ErrorBoundary", async () => {
    vi.resetModules();
    const layout = (await import("../../app/_layout")) as { ErrorBoundary?: unknown };
    const boundary = await loadBoundaryModule();
    expect(boundary.RootErrorBoundary).toBe(boundary.WebRootErrorBoundary);
    expect(layout.ErrorBoundary).toBe(boundary.WebRootErrorBoundary);
  });
});
