import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Chrome inside the panel reaches expo-localization (no native `expo` global under
// happy-dom). Device locale is not under test — stub it at the seam, as the
// sibling render suites do.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const controller = vi.hoisted(() => ({
  busyProvider: null as string | null,
  isProviderSupported: vi.fn(() => true),
  link: vi.fn(),
  state: {
    canUnlink: { facebook: false, google: false, line: false, telegram: false },
    links: { facebook: false, google: false, line: false, telegram: false },
  },
  unlink: vi.fn(),
}));

vi.mock("@mobile/account/useSocialLinks", () => ({
  useSocialLinks: () => controller,
}));

vi.mock("@mobile/account/useLinkedMyCashbackAccountRows", () => ({
  useLinkedMyCashbackAccountRows: () => [],
}));

const toastShow = vi.hoisted(() => vi.fn());
vi.mock("@mobile/hooks/useToast", () => ({
  useToast: () => ({ show: toastShow }),
}));

import { ProfileInfoPanel } from "@mobile/components/ProfileInfoPanel";
import { haptics } from "@mobile/lib/haptics";

function renderPanel() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ProfileInfoPanel, { session: { access_token: "token" } }),
    ),
  );
}

beforeEach(() => {
  controller.busyProvider = null;
  controller.isProviderSupported.mockReset().mockReturnValue(true);
  controller.state = {
    canUnlink: { facebook: false, google: false, line: false, telegram: false },
    links: { facebook: false, google: false, line: false, telegram: false },
  };
  controller.link.mockReset().mockResolvedValue({ status: "linked" });
  controller.unlink.mockReset().mockResolvedValue({ status: "unlinked" });
  toastShow.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Profile social links — the Link buttons do something", () => {
  it("given an unlinked provider > then tapping Link runs the link flow, not a coming-soon toast", async () => {
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Link with Google" }));

    await waitFor(() => {
      expect(controller.link).toHaveBeenCalledWith("google");
    });
    expect(toastShow).toHaveBeenCalledWith("Account linked.");
    expect(toastShow).not.toHaveBeenCalledWith(
      expect.stringContaining("not available yet"),
    );
  });

  it("given a linked provider > then it shows Linked and unlinks on tap", async () => {
    controller.state = {
      canUnlink: { facebook: false, google: false, line: true, telegram: false },
      links: { facebook: false, google: false, line: true, telegram: false },
    };
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Unlink Link with Line" }));

    await waitFor(() => {
      expect(controller.unlink).toHaveBeenCalledWith("line");
    });
    expect(toastShow).toHaveBeenCalledWith("Account unlinked.");
  });

  // #1225 — presentation guards. The Linked pill used to be the same solid
  // primary fill as the Link CTA (state indistinguishable from action) and the
  // Unlink control was blue underlined text, i.e. a stray hyperlink.
  it("given the social rows > then Linked reads as status and Unlink as a bordered control", () => {
    const panelSource = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../components/ProfileInfoPanel.tsx"),
      "utf8",
    );
    // Comments explaining each fix necessarily name the value being removed, so
    // assert against code only — a grep that also reads prose is not a receipt.
    const styleBlock = (name: string) =>
      (panelSource.match(new RegExp(` {2}${name}: \\{[\\s\\S]*?\\n {2}\\}`))?.[0] ?? "").replace(
        /\/\/.*$/gm,
        "",
      );

    const linkedPill = styleBlock("linkedPill");
    expect(linkedPill).toContain("backgroundColor: colors.primarySoft");
    expect(linkedPill).not.toContain("backgroundColor: colors.primary,");

    const unlinkText = styleBlock("unlinkText");
    expect(unlinkText).not.toContain("textDecorationLine");
    expect(unlinkText).not.toContain("colors.link");

    // Row alignment: the actions group must not bottom-align against a centred row.
    const actions = styleBlock("linkedAccountActions");
    expect(actions).toContain('alignItems: "center"');
    expect(actions).not.toContain("alignSelf");

    // Desktop pair fills the card; no hardcoded 48% width, no native-hostile calc().
    const desktopRow = styleBlock("socialRowDesktop");
    expect(desktopRow).toContain("flexGrow: 1");
    expect(desktopRow).toContain('width: "auto"');
    expect(desktopRow).not.toContain("calc(");
  });

  // can_unlink: false means the API would refuse — offering the button anyway
  // would promise a lockout it is going to reject.
  it("given a linked provider that cannot be unlinked > then no Unlink control is offered", () => {
    controller.state = {
      canUnlink: { facebook: false, google: false, line: false, telegram: false },
      links: { facebook: false, google: true, line: false, telegram: false },
    };
    renderPanel();

    expect(screen.queryByRole("button", { name: "Unlink Link with Google" })).toBeNull();
    expect(screen.getAllByText("Linked").length).toBeGreaterThan(0);
  });

  it("given a refusal > then it surfaces that refusal's own copy", async () => {
    controller.state = {
      canUnlink: { facebook: false, google: false, line: true, telegram: false },
      links: { facebook: false, google: false, line: true, telegram: false },
    };
    controller.unlink.mockResolvedValue({ status: "failed", code: "LAST_METHOD" });
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Unlink Link with Line" }));

    await waitFor(() => {
      expect(toastShow).toHaveBeenCalledWith(
        "This is the only way you can sign in, so it cannot be unlinked. Add another sign-in method first.",
      );
    });
  });

  // A closed popup is the member changing their mind; a redirect is work in
  // flight. Neither is a failure worth a toast.
  it.each(["cancelled", "redirecting"] as const)(
    "given the %s outcome > then it stays silent",
    async (status) => {
      controller.link.mockResolvedValue({ status });
      renderPanel();

      fireEvent.click(screen.getByRole("button", { name: "Link with Telegram" }));

      await waitFor(() => {
        expect(controller.link).toHaveBeenCalledWith("telegram");
      });
      expect(toastShow).not.toHaveBeenCalled();
    },
  );

  it("given a build with no backend to link against > then the coming-soon toast is kept", async () => {
    controller.isProviderSupported.mockReturnValue(false);
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Link with Facebook" }));

    await waitFor(() => {
      expect(toastShow).toHaveBeenCalledWith(
        "This sign-in method is not available yet. Try another option or check back later.",
      );
    });
    expect(controller.link).not.toHaveBeenCalled();
  });

  it("haptics > a sign-in method not available yet is refused with the Warning feel (owner, 2026-10-24)", async () => {
    const moment = vi.spyOn(haptics, "moment").mockResolvedValue();
    try {
      controller.isProviderSupported.mockReturnValue(false);
      renderPanel();

      fireEvent.click(screen.getByRole("button", { name: "Link with Facebook" }));

      await waitFor(() => expect(toastShow).toHaveBeenCalled());
      expect(moment.mock.calls).toEqual([["attention"]]);
    } finally {
      moment.mockRestore();
    }
  });

  it("haptics > a link that lands is a success, once", async () => {
    const moment = vi.spyOn(haptics, "moment").mockResolvedValue();
    try {
      renderPanel();

      fireEvent.click(screen.getByRole("button", { name: "Link with Telegram" }));

      await waitFor(() => expect(toastShow).toHaveBeenCalledWith("Account linked."));
      expect(moment.mock.calls).toEqual([["success"]]);
    } finally {
      moment.mockRestore();
    }
  });

  it("given a provider mid-flight > then its row reports progress", () => {
    controller.busyProvider = "google";
    renderPanel();

    expect(screen.getByText("Linking…")).toBeTruthy();
  });
});
