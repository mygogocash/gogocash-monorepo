// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  ADMIN_DESKTOP_NAV_MIN_PX,
  isAdminOverlayNav,
  SidebarProvider,
  useSidebar,
} from "./SidebarContext";

afterEach(() => {
  cleanup();
  document.body.style.overflow = "";
});

function Probe() {
  const { isExpanded, isMobileOpen, toggleMobileSidebar } = useSidebar();
  return (
    <div>
      <span data-testid="expanded">{String(isExpanded)}</span>
      <span data-testid="overlay-open">{String(isMobileOpen)}</span>
      <button type="button" onClick={toggleMobileSidebar}>
        toggle overlay
      </button>
    </div>
  );
}

function setViewportWidth(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
  window.dispatchEvent(new Event("resize"));
}

function renderAtWidth(widthPx: number) {
  setViewportWidth(widthPx);
  return render(
    <SidebarProvider>
      <Probe />
    </SidebarProvider>,
  );
}

describe("isAdminOverlayNav", () => {
  it("given width just under the desktop cutoff > then overlay nav is used", () => {
    expect(ADMIN_DESKTOP_NAV_MIN_PX).toBe(1024);
    expect(isAdminOverlayNav(ADMIN_DESKTOP_NAV_MIN_PX - 1)).toBe(true);
  });

  it("given width at the desktop cutoff > then desktop nav is used", () => {
    expect(isAdminOverlayNav(ADMIN_DESKTOP_NAV_MIN_PX)).toBe(false);
  });
});

describe("SidebarContext", () => {
  it("given width 800 > then overlay nav is used (desktop expand flag off)", async () => {
    renderAtWidth(800);
    await waitFor(() => {
      expect(screen.getByTestId("expanded")).toHaveTextContent("false");
    });
    expect(screen.getByTestId("overlay-open")).toHaveTextContent("false");
  });

  it("given width 1100 > then desktop nav is used and overlay is closed", async () => {
    renderAtWidth(1100);
    await waitFor(() => {
      expect(screen.getByTestId("expanded")).toHaveTextContent("true");
    });
    expect(screen.getByTestId("overlay-open")).toHaveTextContent("false");
  });

  it("given overlay open at 800 then resize to 1100 > then overlay closes and body can scroll", async () => {
    renderAtWidth(800);
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "toggle overlay" }),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "toggle overlay" }));
    expect(screen.getByTestId("overlay-open")).toHaveTextContent("true");
    expect(document.body.style.overflow).toBe("hidden");

    setViewportWidth(1100);
    // The scroll lock is released by a passive effect, which can flush after
    // the commit that shows the closed overlay; CI caught the gap (#3961).
    // Wait for both, not one then the other.
    await waitFor(() => {
      expect(screen.getByTestId("overlay-open")).toHaveTextContent("false");
      expect(document.body.style.overflow).not.toBe("hidden");
    });
  });
});
