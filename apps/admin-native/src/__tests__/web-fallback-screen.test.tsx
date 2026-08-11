// @vitest-environment happy-dom
import { fireEvent, screen } from "@testing-library/react";
// Themed components need a provider: useThemedStyles throws without one so
// that unstyled UI fails loudly rather than silently.
import { renderWithTheme as render } from "@admin/test-support/renderWithTheme";
import { beforeEach, describe, expect, it, vi } from "vitest";

const openURL = vi.fn<(url: string) => Promise<void>>();

vi.mock("expo-linking", () => ({
  openURL: (url: string) => openURL(url),
}));

vi.mock("expo-router", () => ({
  Link: ({ href, children }: { href: string; children: unknown }) => (
    <a href={href}>{children as never}</a>
  ),
}));

import { WebFallbackScreen } from "@admin/screens/WebFallbackScreen";

const props = {
  pathname: "/withdraw/abc123",
  pattern: "/withdraw/[id]",
  reason: "money-path screens require an explicit parallel-run approval",
  webAdminBaseUrl: "https://admin-staging.gogocash.co",
};

describe("WebFallbackScreen", () => {
  beforeEach(() => openURL.mockReset());

  it("shows the resolver's reason verbatim, so the gate is auditable in the field", () => {
    render(<WebFallbackScreen {...props} />);
    expect(screen.getByText(/parallel-run approval/)).toBeTruthy();
    expect(screen.getByText(/\/withdraw\/\[id\]/)).toBeTruthy();
  });

  it("opens the resolved path on the matching environment — no brackets or query", () => {
    openURL.mockResolvedValueOnce(undefined);
    render(<WebFallbackScreen {...props} />);

    fireEvent.click(screen.getByRole("button"));

    expect(openURL).toHaveBeenCalledTimes(1);
    const url = openURL.mock.calls[0][0];
    expect(url).toBe("https://admin-staging.gogocash.co/withdraw/abc123");
    expect(url).not.toContain("[");
    expect(url).not.toContain("?");
  });

  it("keeps a way back to the directory — the navigator is not mounted behind this screen", () => {
    render(<WebFallbackScreen {...props} />);
    const back = screen
      .getAllByRole("link")
      .find((a) => a.getAttribute("href") === "/");
    expect(back).toBeTruthy();
  });

  it("falls back to a selectable address when no browser can be opened", async () => {
    openURL.mockRejectedValueOnce(new Error("no handler"));
    render(<WebFallbackScreen {...props} />);

    fireEvent.click(screen.getByRole("button"));

    expect(await screen.findByText(/Could not open a browser/)).toBeTruthy();
    expect(
      screen.getByText("https://admin-staging.gogocash.co/withdraw/abc123"),
    ).toBeTruthy();
  });
});
