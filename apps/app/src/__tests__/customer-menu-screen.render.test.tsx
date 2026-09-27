import { act, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock("expo-router", () => ({
  usePathname: () => "/coupons",
  useLocalSearchParams: () => ({}),
  useRouter: () => ({
    navigate,
    dismissTo: navigate,
    replace: navigate,
    push: navigate,
  }),
}));
vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => true,
}));
import { CustomerMenuScreen } from "@mobile/navigation/CustomerMenuScreen";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { BottomNavHostProvider } from "@mobile/navigation/bottomNavHost";

let nextFrame = 0;
let frames: Map<number, FrameRequestCallback>;
beforeEach(() => {
  frames = new Map();
  navigate.mockClear();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});
afterEach(() => vi.unstubAllGlobals());
function paint() {
  act(() => {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((callback) => callback(performance.now()));
  });
}
const page = (text = "Loaded deals") => (
  <CustomerShellContext.Provider value="v2">
    <CustomerMenuScreen title="Deals">
      <div>{text}</div>
    </CustomerMenuScreen>
  </CustomerShellContext.Provider>
);

describe("menu first paint", () => {
  it("paints a skeleton and usable menu before mounting content, without replacing the menu afterward", () => {
    const { rerender } = render(page());
    expect(screen.queryByText("Loaded deals")).toBeNull();
    expect(screen.getByRole("progressbar", { name: /Deals/ })).toBeTruthy();
    const menu = screen.getByTestId("customer-bottom-nav-bar");
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    expect(navigate).toHaveBeenCalledWith("/");
    paint();
    expect(screen.queryByText("Loaded deals")).toBeNull();
    paint();
    expect(screen.getByText("Loaded deals")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByTestId("customer-bottom-nav-bar")).toBe(menu);
    rerender(page("Refreshed deals"));
    expect(screen.getByText("Refreshed deals")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("does not duplicate the menu already owned by the tabs layout", () => {
    render(<BottomNavHostProvider>{page()}</BottomNavHostProvider>);
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(screen.queryByTestId("customer-bottom-nav-bar")).toBeNull();
  });

  it("cancels pending content when the user leaves before it paints", () => {
    const mounted = vi.fn();
    function Content() {
      useEffect(mounted, []);
      return <div>Late content</div>;
    }
    const { unmount } = render(
      <CustomerShellContext.Provider value="v2">
        <CustomerMenuScreen title="Deals">
          <Content />
        </CustomerMenuScreen>
      </CustomerShellContext.Provider>,
    );
    paint();
    unmount();
    paint();
    expect(mounted).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);
  });

  it("keeps legacy content immediate and leaves its navigation ownership unchanged", () => {
    render(
      <CustomerMenuScreen title="Deals">
        <div>Legacy deals</div>
      </CustomerMenuScreen>,
    );
    expect(screen.getByText("Legacy deals")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByTestId("customer-bottom-nav-bar")).toBeNull();
  });
});
