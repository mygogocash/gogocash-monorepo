// @vitest-environment happy-dom
/**
 * Sign-in options (tab 72, #4264): one render check per drawn board, the
 * Super Admin gate, and the classic server refusal words.
 */
import React from "react";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FRAME_ICON_PATHS } from "../frame/frameIcons";

const api = vi.hoisted(() => ({
  getAuthProviderAvailability: vi.fn(),
  patchAuthProviderAvailability: vi.fn(),
  authProviderAvailabilityQueryKey: (market?: string) =>
    ["admin", "auth-provider-availability", market ?? "base"] as const,
}));

const perms = vi.hoisted(() => ({
  apiRole: "superadmin" as string | undefined,
  countrySet: "all" as "all" | readonly string[],
  ready: true,
}));

vi.mock("@/lib/api/adminModulesApi", () => api);

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: perms.apiRole,
    countrySet: perms.countrySet,
    ready: perms.ready,
    can: () => true,
    canAny: () => true,
    canMutateGlobal: true,
    role: perms.apiRole === "superadmin" ? "super_admin" : "viewer",
    rolesLoaded: true,
    isHq: perms.countrySet === "all",
    scope: { kind: "hq" },
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import SignInOptionsPage from "./SignInOptionsPage";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <SignInOptionsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.apiRole = "superadmin";
  perms.countrySet = "all";
  perms.ready = true;
  api.getAuthProviderAvailability.mockReset().mockResolvedValue({
    ios: { apple: true, google: true },
    android: { google: true, line: true },
    web: { google: true, facebook: true, line: true, telegram: true },
    miniapp: { line: true, google: true },
  });
  api.patchAuthProviderAvailability.mockReset().mockResolvedValue({
    ios: { apple: true, google: false },
  });
});

afterEach(() => {
  cleanup();
});

describe("SignInOptionsPage boards", () => {
  it("given each way to sign in > then its row shows its own icon beside the name (owner's picks, 13 Nov 2026)", async () => {
    renderPage();
    await screen.findByLabelText("Google on iPhone");
    for (const [provider, icon] of [
      ["Apple", "apple"],
      ["Google", "google"],
      ["Facebook", "facebook"],
      ["LINE", "line"],
      ["Telegram", "telegram"],
    ] as const) {
      const row = screen.getByRole("rowheader", { name: provider });
      const svg = row.querySelector("svg");
      expect(svg?.getAttribute("aria-hidden"), provider).toBe("true");
      expect(svg?.querySelector("path")?.getAttribute("d"), provider).toBe(
        FRAME_ICON_PATHS[icon],
      );
    }
  });

  it("1A Sign-in options > country picker, provider grid with LINE mini app, Apple rule quiet", async () => {
    renderPage();

    expect(
      await screen.findByRole("heading", { name: "Sign-in options" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Country.*Base \(all countries\)/i }),
    ).toBeTruthy();

    // Wait for the matrix (PageHeader paints before the query settles).
    expect(await screen.findByLabelText("Google on iPhone")).toBeTruthy();
    expect(screen.getByLabelText("LINE on LINE mini app")).toBeTruthy();

    for (const provider of [
      "Apple",
      "Google",
      "Facebook",
      "LINE",
      "Telegram",
    ]) {
      expect(screen.getByRole("rowheader", { name: provider })).toBeTruthy();
    }
    for (const platform of ["iPhone", "Android", "Website", "LINE mini app"]) {
      expect(screen.getByRole("columnheader", { name: platform })).toBeTruthy();
    }

    expect(screen.getAllByText("Not available here").length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Unsaved changes" }),
    ).toBeNull();
  });

  it("1B Unsaved change > sticky bar with count, Undo, and Save", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByLabelText("Google on Website"));

    const bar = await screen.findByRole("region", { name: "Unsaved changes" });
    expect(within(bar).getByText("1 unsaved change")).toBeTruthy();
    expect(
      within(bar).getByRole("button", { name: "Undo changes" }),
    ).toBeTruthy();
    expect(
      within(bar).getByRole("button", {
        name: "Save sign-in options",
      }),
    ).toBeEnabled();
  });

  it("1B the bar clears the focused field and is one row on a phone > it sets the root's clearance while it shows, does not wrap below 768px, and shows only 'Save' there while the full name stays for screen readers (#5705 P1-6, review r1 L1)", async () => {
    const user = userEvent.setup();
    const clearance = () =>
      document.documentElement.style.getPropertyValue("--admin-bar-clearance");
    renderPage();

    await user.click(await screen.findByLabelText("Google on Website"));
    const bar = await screen.findByRole("region", { name: "Unsaved changes" });
    expect(clearance()).toMatch(
      /^calc\(var\(--admin-dock-height, 0px\) \+ \d+px\)$/,
    );
    expect(bar.className).toContain("max-md:flex-nowrap");
    const save = within(bar).getByRole("button", {
      name: "Save sign-in options",
    });
    expect(save.querySelector(".max-md\\:sr-only")?.textContent).toBe(
      " sign-in options",
    );

    await user.click(within(bar).getByRole("button", { name: "Undo changes" }));
    expect(
      screen.queryByRole("region", { name: "Unsaved changes" }),
    ).toBeNull();
    expect(clearance()).toBe("");
  });

  it("1C The Apple rule blocks Save > red line and Save off", async () => {
    const user = userEvent.setup();
    api.getAuthProviderAvailability.mockResolvedValue({
      ios: { apple: true, google: false },
    });
    renderPage();

    await user.click(await screen.findByLabelText("Apple on iPhone"));
    await user.click(await screen.findByLabelText("Google on iPhone"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Guideline 4\.8/);
    expect(alert.textContent).toMatch(/Saving is blocked/);

    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    expect(
      within(bar).getByRole("button", { name: "Save sign-in options" }),
    ).toBeDisabled();
    expect(api.patchAuthProviderAvailability).not.toHaveBeenCalled();
  });

  it("1D Read only > viewer (analyst@gogocash.co) sees no edit controls", async () => {
    perms.apiRole = "viewer";
    renderPage();

    expect(
      await screen.findByText(
        /Read only\. Changing sign-in options needs a Super Admin/,
      ),
    ).toBeTruthy();
    const google = await screen.findByLabelText("Google on Website");
    expect(google).toBeDisabled();
    expect(
      screen.queryByRole("region", { name: "Unsaved changes" }),
    ).toBeNull();
  });

  it("1D Read only > non-superadmin roles stay read-only", async () => {
    perms.apiRole = "approver";
    renderPage();

    expect(
      await screen.findByText(
        /Read only\. Changing sign-in options needs a Super Admin/,
      ),
    ).toBeTruthy();
    expect(await screen.findByLabelText("Google on Website")).toBeDisabled();
  });

  it("1E Could not save > shows the server's words", async () => {
    const user = userEvent.setup();
    api.patchAuthProviderAvailability.mockRejectedValue({
      response: {
        status: 409,
        data: {
          message:
            "iOS cannot offer a third-party login service unless Sign in with Apple is also enabled (App Store Review Guideline 4.8).",
        },
      },
    });
    renderPage();

    await user.click(await screen.findByLabelText("Facebook on Website"));
    await user.click(
      screen.getByRole("button", { name: "Save sign-in options" }),
    );

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(
        /Sign in with Apple/,
      ),
    );
  });

  it("saves only changed cells for a country overlay", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(
      screen.getByRole("button", { name: /Country.*Base \(all countries\)/i }),
    );
    await user.click(screen.getByRole("option", { name: /Thailand/i }));

    await waitFor(() =>
      expect(api.getAuthProviderAvailability).toHaveBeenCalledWith("TH"),
    );

    await user.click(await screen.findByLabelText("Google on Website"));
    await user.click(
      screen.getByRole("button", {
        name: "Save sign-in options for Thailand",
      }),
    );

    await waitFor(() =>
      expect(api.patchAuthProviderAvailability).toHaveBeenCalledWith(
        [{ platform: "web", provider: "google", enabled: false }],
        "TH",
      ),
    );
  });

  it("Undo changes clears the bar without writing", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByLabelText("Google on Website"));
    expect(
      screen.getByRole("region", { name: "Unsaved changes" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo changes" }));
    expect(
      screen.queryByRole("region", { name: "Unsaved changes" }),
    ).toBeNull();
    expect(api.patchAuthProviderAvailability).not.toHaveBeenCalled();
  });
});
