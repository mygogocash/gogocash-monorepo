// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import QuestRoute from "@/app/(admin)/(others-pages)/quest/page";

const nav = vi.hoisted(() => ({ query: "" }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(nav.query),
}));

vi.mock("@/redesign/quest-list/QuestListPage", () => ({
  default: function MockQuestListPage() {
    return <div data-testid="quest-list-redesign">Quest list redesign</div>;
  },
}));

vi.mock("@/app/(admin)/(others-pages)/quest/QuestPageClient", () => ({
  default: function MockClassic() {
    return <div data-testid="quest-list-classic">Classic quest list</div>;
  },
}));

vi.mock("@/components/common/PageBreadCrumb", () => ({
  default: function Breadcrumb() {
    return <div>breadcrumb</div>;
  },
}));

vi.mock("@/components/quest/QuestSubNav", () => ({
  default: function SubNav() {
    return <div>subnav</div>;
  },
}));

vi.mock("@/lib/nextAppPageProps", () => ({
  awaitPageDynamicProps: async () => undefined,
}));

afterEach(() => {
  nav.query = "";
  cleanup();
  vi.unstubAllEnvs();
});

describe("/quest: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=quest-list > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-list");
    const ui = await QuestRoute({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({}),
    });
    render(ui);
    expect(screen.getByTestId("quest-list-redesign")).toBeTruthy();
    expect(screen.queryByTestId("quest-list-classic")).toBeNull();
  });

  it("given the piece off > then the classic page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-home");
    const ui = await QuestRoute({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({}),
    });
    render(ui);
    expect(screen.getByTestId("quest-list-classic")).toBeTruthy();
    expect(screen.queryByTestId("quest-list-redesign")).toBeNull();
  });

  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const ui = await QuestRoute({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({}),
    });
    render(ui);
    expect(screen.getByTestId("quest-list-redesign")).toBeTruthy();
  });
});

describe("/quest?panel=…: shortcuts the redesigned list cannot show (#5128)", () => {
  it.each(["winners", "rewards", "tasks"])(
    "given quest-list on and panel=%s > then the classic page, which owns the panel",
    async (panel) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-list");
      nav.query = `panel=${panel}`;
      const ui = await QuestRoute({
        params: Promise.resolve({}),
        searchParams: Promise.resolve({ panel }),
      });
      render(ui);
      expect(screen.getByTestId("quest-list-classic")).toBeTruthy();
      expect(screen.queryByTestId("quest-list-redesign")).toBeNull();
    },
  );

  it("given quest-list on and no panel > then still the redesigned list", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-list");
    const ui = await QuestRoute({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({}),
    });
    render(ui);
    expect(screen.getByTestId("quest-list-redesign")).toBeTruthy();
  });
});
