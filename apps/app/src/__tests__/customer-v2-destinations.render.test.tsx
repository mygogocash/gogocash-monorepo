import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
const { dismissTo, push } = vi.hoisted(() => ({ dismissTo: vi.fn(), push: vi.fn() }));
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  usePathname: () => "/coupons",
  useRouter: () => ({ dismissTo, push, navigate: vi.fn() }),
}));
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { ToastProvider } from "@mobile/components/Toast";
import DealsRoute from "../../app/coupons";

describe("v2 routed destinations", () => {
  it("keeps the single shared dock available on Promos", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <CustomerShellContext.Provider value="v2">
            <DealsRoute />
          </CustomerShellContext.Provider>
        </ToastProvider>
      </QueryClientProvider>,
    );
    expect(screen.getAllByRole("button", { name: "Home" })).toHaveLength(1);
    expect(
      screen
        .getByRole("button", { name: "Promos" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByRole("button", { name: "Activity" })).toBeTruthy();
    // Me left the bar (Profile opens from Home's avatar).
    expect(screen.queryByRole("button", { name: "Me" })).toBeNull();
    expect(screen.getAllByRole("heading", { name: "Promos" })).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Deals" })).toBeNull();
    expect(screen.queryByText("Coupons", { exact: true })).toBeNull();
    fireEvent.click(
      await screen.findByRole("button", { name: "Browse shops" }),
    );
    expect(screen.getAllByTestId("customer-bottom-nav-bar")).toHaveLength(1);
    expect(dismissTo).toHaveBeenCalledWith("/shops");
    expect(push).not.toHaveBeenCalledWith("/shops");
    fireEvent.click(screen.getByRole("button", { name: "Promos" }));
  });
});
