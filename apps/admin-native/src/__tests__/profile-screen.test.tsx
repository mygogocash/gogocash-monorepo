// @vitest-environment happy-dom
import { screen, waitFor } from "@testing-library/react";
// Themed components need a provider: useThemedStyles throws without one so
// that unstyled UI fails loudly rather than silently.
import { renderWithTheme as render } from "@admin/test-support/renderWithTheme";
import { describe, expect, it, vi } from "vitest";

import { ProfileScreen } from "@admin/screens/ProfileScreen";

const request = vi.hoisted(() =>
  vi.fn().mockRejectedValue(new Error("profile unavailable")),
);

vi.mock("@admin/api/sharedClient", () => ({
  getSharedAdminApiClient: async () => ({ request }),
}));

describe("ProfileScreen", () => {
  it("shows the signed-in admin's real identity", () => {
    render(
      <ProfileScreen
        state={{
          status: "signed-in",
          identity: { _id: "admin-1", role: "support", writesEnabled: false },
        }}
        onSignOut={vi.fn()}
      />,
    );
    expect(screen.getByText("admin-1")).toBeTruthy();
    expect(screen.getByText("support")).toBeTruthy();
  });

  it("never renders a token — the hook does not expose one", () => {
    const { container } = render(
      <ProfileScreen
        state={{
          status: "signed-in",
          identity: { _id: "admin-1", role: "support", writesEnabled: false },
        }}
        onSignOut={vi.fn()}
      />,
    );
    // Guards against a future edit widening the props to carry the session.
    expect(container.textContent).not.toMatch(/eyJ|Bearer|refresh/i);
  });

  it("falls back to an em dash rather than rendering empty identity fields", () => {
    render(
      <ProfileScreen
        state={{
          status: "signed-in",
          identity: { _id: "", role: "", writesEnabled: false },
        }}
        onSignOut={vi.fn()}
      />,
    );
    expect(screen.getAllByText("—")).toHaveLength(3);
  });

  it("shows the /profile geo scope when the request succeeds", async () => {
    request.mockResolvedValueOnce({
      scope: { kind: "country", countryCodes: ["TH"] },
      countrySet: ["TH"],
    });
    render(
      <ProfileScreen
        state={{
          status: "signed-in",
          identity: { _id: "admin-1", role: "support", writesEnabled: false },
        }}
        onSignOut={vi.fn()}
      />,
    );
    await waitFor(() =>
      expect(screen.getByText("Viewing: Thailand")).toBeTruthy(),
    );
  });

  it("says so plainly when signed out", () => {
    render(
      <ProfileScreen state={{ status: "signed-out" }} onSignOut={vi.fn()} />,
    );
    expect(screen.getByText("Not signed in.")).toBeTruthy();
  });

  it("signs out on press", () => {
    const onSignOut = vi.fn();
    render(
      <ProfileScreen
        state={{
          status: "signed-in",
          identity: { _id: "a", role: "support", writesEnabled: false },
        }}
        onSignOut={onSignOut}
      />,
    );
    // Query the accessibility label: the button and its inner Text both carry
    // the visible string, so both a text and a role query are ambiguous here.
    screen.getByLabelText("Sign out of the admin app").click();
    expect(onSignOut).toHaveBeenCalled();
  });

  it("warns the operator when sign-out could not clear the persisted session", () => {
    render(
      <ProfileScreen
        state={{
          status: "signed-in",
          identity: { _id: "a", role: "support", writesEnabled: false },
          error:
            "Sign-out failed. Your session is still active on this device. Try again.",
        }}
        onSignOut={vi.fn()}
      />,
    );

    expect(screen.getByRole("alert").textContent).toMatch(
      /session is still active/i,
    );
  });
});
