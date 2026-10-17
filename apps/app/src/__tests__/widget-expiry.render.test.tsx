import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { NavigationContext } from "expo-router/react-navigation";
import { AppState } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useFloatingWidget } from "@mobile/screens/home/floatingWidget/useFloatingWidget";

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ apiUrl: "https://api.test", accountDataSource: "backend" }),
}));
vi.mock("@mobile/i18n/useCatalogCountry", () => ({ useCatalogCountry: () => "TH" }));

function Home() {
  const widget = useFloatingWidget(true);
  return <span>{widget?.label ?? "No widget"}</span>;
}

describe("floating widget local expiry", () => {
  const NOW = Date.parse("2026-09-28T01:00:00Z");
  const HOUR = 3_600_000;
  let client: QueryClient;
  let fetchWidget: ReturnType<typeof vi.fn>;
  let rejectRefresh: (error: Error) => void;
  let foreground: Set<(state: string) => void>;
  let navigationEvents: Map<string, Set<() => void>>;
  let focused: boolean;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(NOW);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    foreground = new Set();
    navigationEvents = new Map();
    focused = true;
    const pending = new Promise<Response>((_resolve, reject) => { rejectRefresh = reject; });
    fetchWidget = vi.fn(() => pending);
    vi.stubGlobal("fetch", fetchWidget);
    vi.spyOn(AppState, "addEventListener").mockImplementation(((_event: string, listener: (state: string) => void) => {
      foreground.add(listener);
      return { remove: () => foreground.delete(listener) };
    }) as typeof AppState.addEventListener);
  });

  afterEach(() => {
    cleanup();
    client.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function advance(ms: number) {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  }

  async function mount(endsInMs: number) {
    fetchWidget.mockResolvedValueOnce(new Response(JSON.stringify({ widget: {
      id: "expiring-widget", label: "Limited rewards",
      imageUrl: "https://media.gogocash.co/widget.png", animatedImageUrl: null,
      motion: "none", link: { kind: "app", destination: "quest" },
      endsAt: new Date(NOW + endsInMs).toISOString(),
    } }), { status: 200 }));
    const navigation = {
      isFocused: () => focused,
      addListener: (event: string, listener: () => void) => {
        const listeners = navigationEvents.get(event) ?? new Set<() => void>();
        listeners.add(listener);
        navigationEvents.set(event, listeners);
        return () => listeners.delete(listener);
      },
    };
    render(<QueryClientProvider client={client}>
      <NavigationContext.Provider value={navigation as never}><Home /></NavigationContext.Provider>
    </QueryClientProvider>);
    await advance(1);
    expect(screen.getByText("Limited rewards")).toBeTruthy();
    expect(fetchWidget).toHaveBeenCalledTimes(1);
  }

  function focus(value: boolean) {
    act(() => {
      focused = value;
      navigationEvents.get(value ? "focus" : "blur")?.forEach((listener) => listener());
    });
  }

  function app(state: string) {
    act(() => foreground.forEach((listener) => listener(state)));
  }

  it("hides at the deadline while the expiry refetch remains pending, without polling", async () => {
    await mount(10_000);
    await advance(9_998);
    expect(screen.getByText("Limited rewards")).toBeTruthy();
    await advance(1);
    expect(screen.getByText("No widget")).toBeTruthy();
    expect(fetchWidget).toHaveBeenCalledTimes(2);
    await advance(3 * HOUR);
    expect(screen.getByText("No widget")).toBeTruthy();
    expect(fetchWidget).toHaveBeenCalledTimes(2);
  });

  it("rearms a deadline more than 24 hours away without intermediate refetches", async () => {
    await mount(25 * HOUR);
    await advance(24 * HOUR);
    expect(screen.getByText("Limited rewards")).toBeTruthy();
    expect(fetchWidget).toHaveBeenCalledTimes(1);
    await advance(HOUR - 1);
    expect(screen.getByText("No widget")).toBeTruthy();
    expect(fetchWidget).toHaveBeenCalledTimes(2);
  });

  it.each(["focus", "foreground"])("hides an expired cached widget on %s return while refresh is pending", async (event) => {
    await mount(10_000);
    if (event === "focus") focus(false);
    else app("background");
    await advance(20_000);
    expect(fetchWidget).toHaveBeenCalledTimes(1);
    if (event === "focus") focus(true);
    else app("active");
    expect(screen.getByText("No widget")).toBeTruthy();
    expect(fetchWidget).toHaveBeenCalledTimes(2);
  });

  it("keeps an expired widget hidden after the refresh rejects and clears the cached response", async () => {
    await mount(10_000);
    await advance(10_000);
    expect(screen.getByText("No widget")).toBeTruthy();
    await act(async () => { rejectRefresh(new Error("offline")); });
    await advance(1);
    expect(screen.getByText("No widget")).toBeTruthy();
    // Rolling the device clock back makes the old campaign eligible again;
    // a rejected fetch must have cleared it, not merely hidden it by time.
    vi.setSystemTime(NOW);
    focus(false);
    focus(true);
    expect(screen.getByText("No widget")).toBeTruthy();
  });
});
