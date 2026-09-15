import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { CustomerHomeScreen } from "@mobile/screens/CustomerHomeScreen";

/**
 * Strings this mount is allowed to print. Each entry is a real, documented
 * harness or intentional-path message — not a deprecation we should have
 * converted. A new unexpected `console.error` / RN-web deprecation warn
 * must fail this file, not get added here.
 */
const ALLOWED_CONSOLE_SUBSTRINGS: readonly string[] = [
  // Vitest/happy-dom: Node's localStorage warning is out of scope (plan
  // non-goal). It should not appear here; listed only if the runner surfaces
  // it through console.warn in this environment.
  "localStorage is not available because --localstorage-file was not provided",
];

const DEFAULT_WINDOW_WIDTH = window.innerWidth;

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
    writable: true,
  });
}

function renderHome() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      LocaleProvider,
      {},
      createElement(
        ToastProvider,
        {},
        createElement(
          FavoriteBrandsProvider,
          {},
          createElement(
            QueryClientProvider,
            { client: queryClient },
            createElement(CustomerHomeScreen),
          ),
        ),
      ),
    ),
  );
}

function formatConsoleArgs(args: unknown[]): string {
  return args
    .map((arg) => {
      if (typeof arg === "string") return arg;
      if (arg instanceof Error) return arg.message;
      try {
        return String(arg);
      } catch {
        return "[unprintable]";
      }
    })
    .join(" ");
}

function isAllowed(message: string): boolean {
  return ALLOWED_CONSOLE_SUBSTRINGS.some((allowed) => message.includes(allowed));
}

describe("customer home mount stays console-quiet", () => {
  const errors: string[] = [];
  const warns: string[] = [];
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errors.length = 0;
    warns.length = 0;
    errorSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(formatConsoleArgs(args));
    });
    warnSpy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warns.push(formatConsoleArgs(args));
    });
  });

  afterEach(() => {
    errorSpy.mockRestore();
    warnSpy.mockRestore();
    setViewportWidth(DEFAULT_WINDOW_WIDTH);
  });

  it("does not allowlist the RN-web deprecations this suite exists to catch", () => {
    const banned = [
      "props.pointerEvents is deprecated",
      'shadow*" style props are deprecated',
      "textShadow",
    ];
    for (const needle of banned) {
      expect(
        ALLOWED_CONSOLE_SUBSTRINGS.some((allowed) => allowed.includes(needle)),
      ).toBe(false);
    }
  });

  it("mounts CustomerHomeScreen without unexpected console.error or RN-web deprecation warns", () => {
    setViewportWidth(390);
    const view = renderHome();

    const unexpectedErrors = errors.filter((message) => !isAllowed(message));
    const unexpectedWarns = warns.filter((message) => !isAllowed(message));

    expect(unexpectedErrors, unexpectedErrors.join("\n")).toEqual([]);
    expect(unexpectedWarns, unexpectedWarns.join("\n")).toEqual([]);

    view.unmount();
  });
});
