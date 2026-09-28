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
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ dismissTo, push, navigate: vi.fn(), setParams: vi.fn() }),
}));
// A guest: v2 /coupons is public.
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: false, ready: true }),
}));
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { ToastProvider } from "@mobile/components/Toast";
import DealsRoute from "../../app/coupons";

describe("v2 routed destinations", () => {
  it("opens /coupons as the public Promos list for a guest, under the single shared dock", async () => {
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
    // Promos left the bar; the module's tab (Activity while the chat flag is
    // off, as in production) stays selected on /coupons.
    expect(screen.queryByRole("button", { name: "Promos" })).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Activity" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    // Me left the bar (Profile opens from Home's avatar).
    expect(screen.queryByRole("button", { name: "Me" })).toBeNull();

    // A guest gets the list alone, titled Promos: no tab that could only ask
    // them to sign in (the loading skeleton says Promos too).
    expect(await screen.findByTestId("deals-v2-screen")).toBeTruthy();
    expect(screen.getAllByRole("heading", { name: "Promos" })).toHaveLength(1);
    expect(screen.queryByTestId("activity-hub-tabs")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Activity" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Deals" })).toBeNull();
    expect(screen.queryByText("Coupons", { exact: true })).toBeNull();
    // A guest never mounts the wallet body.
    expect(screen.queryByTestId("activity-segment")).toBeNull();

    fireEvent.click(
      await screen.findByRole("button", { name: "Browse shops" }),
    );
    expect(screen.getAllByTestId("customer-bottom-nav-bar")).toHaveLength(1);
    expect(dismissTo).toHaveBeenCalledWith("/shops");
    expect(push).not.toHaveBeenCalled();
  });
});
