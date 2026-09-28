import { createElement } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The GoGoPass gate must tell "the market said live" apart from "we have no
 * answer and the compiled default is live". fetchAppChrome resolves with the
 * network answer, else the last good answer, else undefined; only undefined
 * is "no answer".
 */

const { fetchChrome, region, session } = vi.hoisted(() => ({
  fetchChrome: vi.fn(),
  region: { current: "TH" },
  session: { current: null as { market?: string } | null },
}));
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/navigation/appChrome")>()),
  fetchAppChrome: fetchChrome,
}));
vi.mock("@mobile/i18n/LocaleProvider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/i18n/LocaleProvider")>()),
  useRegion: () => ({ region: region.current, regionSource: "device", setRegion: vi.fn() }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => session.current,
}));

import { resolveAppChrome, type ResolvedAppChrome } from "@gogocash/contracts";
import {
  useGoGoPassChromeAnswer,
  type GoGoPassChromeAnswer,
} from "@mobile/billing/useGoGoPassChromeAnswer";

function chromeWith(gogopass: "hidden" | "live"): ResolvedAppChrome {
  const base = resolveAppChrome([], "TH");
  return { ...base, features: { ...base.features, gogopass } };
}

let seen: GoGoPassChromeAnswer | null = null;
function Probe({ enabled = true }: { readonly enabled?: boolean }) {
  seen = useGoGoPassChromeAnswer(enabled);
  return null;
}

beforeEach(() => {
  seen = null;
  region.current = "TH";
  session.current = null;
  fetchChrome.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("useGoGoPassChromeAnswer", () => {
  it("is unsettled with no answer until the market's chrome resolves", async () => {
    let resolve: (value: ResolvedAppChrome | undefined) => void = () => undefined;
    fetchChrome.mockReturnValue(new Promise((done) => (resolve = done)));
    render(createElement(Probe));
    expect(seen).toEqual({ gogopass: null, settled: false });

    await act(async () => resolve(chromeWith("live")));
    expect(seen).toEqual({ gogopass: "live", settled: true });
  });

  it("a failed fetch with no last good answer settles with no answer (never the compiled default)", async () => {
    fetchChrome.mockResolvedValue(undefined);
    render(createElement(Probe));
    await act(async () => undefined);
    expect(seen).toEqual({ gogopass: null, settled: true });
  });

  it("reports the market's hidden answer", async () => {
    fetchChrome.mockResolvedValue(chromeWith("hidden"));
    render(createElement(Probe));
    await act(async () => undefined);
    expect(seen).toEqual({ gogopass: "hidden", settled: true });
  });

  it("asks for the session's market, as the app chrome does", async () => {
    session.current = { market: "vn" };
    fetchChrome.mockResolvedValue(chromeWith("live"));
    render(createElement(Probe));
    await act(async () => undefined);
    expect(fetchChrome).toHaveBeenCalledTimes(1);
    expect(fetchChrome.mock.calls[0]?.[2]).toBe("VN");
  });

  it("disabled: no request and no answer", async () => {
    render(createElement(Probe, { enabled: false }));
    await act(async () => undefined);
    expect(fetchChrome).not.toHaveBeenCalled();
    expect(seen).toEqual({ gogopass: null, settled: false });
  });
});
