// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { isValidElement, Suspense, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import QuestRoute from "@/app/(admin)/(others-pages)/quest/page";
import QuestListPage from "@/redesign/quest-list/QuestListPage";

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
  cleanup();
  vi.unstubAllEnvs();
});

describe("/quest: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=quest-list > then the redesigned page, inside a Suspense boundary", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-list");
    const ui = await QuestRoute({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({}),
    });
    // The page reads the address (useSearchParams), so it needs a boundary.
    expect(isValidElement(ui) && ui.type).toBe(Suspense);
    expect(
      (ui as ReactElement<{ children: ReactElement }>).props.children.type,
    ).toBe(QuestListPage);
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
