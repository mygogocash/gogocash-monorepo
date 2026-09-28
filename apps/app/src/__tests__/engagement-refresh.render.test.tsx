import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NavigationContext } from "expo-router/react-navigation";
import { AppState } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFloatingWidget } from "@mobile/screens/home/floatingWidget/useFloatingWidget";
import { useFlashSale } from "@mobile/screens/home/flashSale/useFlashSale";
import { usePublicCatalogPullToRefresh } from "@mobile/account/usePublicCatalogPullToRefresh";

vi.mock("@mobile/config/env", () => ({ getMobileEnv: () => ({ apiUrl: "https://api.test", accountDataSource: "backend" }) }));
vi.mock("@mobile/config/featureFlags", async (original) => ({ ...await original<typeof import("@mobile/config/featureFlags")>(), isFlashSaleEnabled: () => true }));
vi.mock("@mobile/i18n/useCatalogCountry", () => ({ useCatalogCountry: () => "TH" }));

function Home({ enabled = true }: { enabled?: boolean }) {
  const widget = useFloatingWidget(enabled);
  useFlashSale({ enabled });
  const { onRefresh } = usePublicCatalogPullToRefresh({ includeHomeEngagement: enabled });
  return <><span>{widget?.label ?? "No widget"}</span><button onClick={() => void onRefresh()}>Refresh Home</button></>;
}

describe("Home appearance refresh lifecycle", () => {
  let foreground: Set<(state: string) => void>;
  let navigationEvents: Map<string, Set<() => void>>;
  let counts: { widget: number; flash: number };
  let revision: number;
  let focused: boolean;
  let release: (() => void) | undefined;
  let pending: Promise<void> | undefined;
  let client: QueryClient;
  let clock: number;

  beforeEach(() => {
    foreground = new Set(); navigationEvents = new Map();
    counts = { widget: 0, flash: 0 }; revision = 1; focused = true;
    pending = undefined; release = undefined;
    clock = Date.parse("2026-09-28T01:00:00Z");
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    vi.spyOn(AppState, "addEventListener").mockImplementation(((_event: string, listener: (state: string) => void) => {
      foreground.add(listener); return { remove: () => foreground.delete(listener) };
    }) as typeof AppState.addEventListener);
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      const widget = input.includes("/floating-widget");
      if (widget) { counts.widget++; await pending; }
      else if (input.includes("/flash-sale/current")) counts.flash++;
      return new Response(JSON.stringify(widget ? { widget: {
        id: "same-widget", label: `Revision ${revision}`, imageUrl: "https://media.gogocash.co/widget.png",
        animatedImageUrl: null, motion: "none", link: { kind: "app", destination: "quest" },
        appearance: { size: revision === 1 ? 64 : 80, shape: "artwork", corner: "top-left" },
        endsAt: "2099-01-01T00:00:00Z",
      } } : { status: "none", campaign: null, serverNow: new Date(clock).toISOString() }), { status: 200 });
    }));
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });
  afterEach(() => { release?.(); client.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  function mount(enabled = true) {
    const navigation = {
      isFocused: () => focused,
      addListener: (event: string, listener: () => void) => {
        const listeners = navigationEvents.get(event) ?? new Set();
        listeners.add(listener); navigationEvents.set(event, listeners);
        return () => listeners.delete(listener);
      },
    };
    return render(<QueryClientProvider client={client}><NavigationContext.Provider value={navigation as never}><Home enabled={enabled} /></NavigationContext.Provider></QueryClientProvider>);
  }
  function navigate(next: boolean) {
    act(() => { focused = next; navigationEvents.get(next ? "focus" : "blur")?.forEach((listener) => listener()); });
  }
  function app(state: string) { act(() => foreground.forEach((listener) => listener(state))); }
  const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

  it("refreshes a same-id widget on re-entry, foreground and pull while respecting the 30s Flash Sale cache", async () => {
    mount();
    await screen.findByText("Revision 1");
    expect(counts).toEqual({ widget: 1, flash: 1 });
    revision = 2;
    navigate(false); navigate(true);
    await screen.findByText("Revision 2");
    expect(counts).toEqual({ widget: 2, flash: 1 });
    revision = 3;
    app("background"); app("active");
    await screen.findByText("Revision 3");
    expect(counts).toEqual({ widget: 3, flash: 1 });
    revision = 4;
    fireEvent.click(screen.getByText("Refresh Home"));
    await screen.findByText("Revision 4");
    expect(counts).toEqual({ widget: 4, flash: 1 });
    clock += 30_001;
    navigate(false); navigate(true);
    await waitFor(() => expect(counts).toEqual({ widget: 5, flash: 2 }));
  });

  it("joins a widget request across focus, foreground and pull refresh bursts", async () => {
    mount(); await screen.findByText("Revision 1");
    pending = new Promise<void>((resolve) => { release = resolve; });
    revision = 2;
    for (let n = 0; n < 3; n++) {
      navigate(false); navigate(true); app("background"); app("active");
      fireEvent.click(screen.getByText("Refresh Home"));
      await flush();
    }
    expect(counts.widget).toBe(2);
    release?.(); await screen.findByText("Revision 2");
  });

  it("refreshes when remounted with fresh cached widget data", async () => {
    const view = mount(); await screen.findByText("Revision 1"); view.unmount();
    revision = 2; mount(); await screen.findByText("Revision 2");
    expect(counts).toEqual({ widget: 2, flash: 1 });
  });

  it("does not refresh a hidden tab on foreground or a disabled surface", async () => {
    const view = mount(); await screen.findByText("Revision 1");
    navigate(false); app("background"); app("active"); await flush();
    expect(counts).toEqual({ widget: 1, flash: 1 });
    view.unmount(); mount(false); navigate(true); app("background"); app("active"); await flush();
    expect(counts).toEqual({ widget: 1, flash: 1 });
  });
});
